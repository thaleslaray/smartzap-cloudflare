import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  buildForkWrangler,
  classifyDatabaseOwnership,
  classifyForkResources,
  deploymentId,
  deploymentResourceNames,
  parseD1Databases,
  parseQueueConsumers,
  parseQueueNames,
  queueConsumerSpecs,
  resolveSecretInputs,
  assertOwnedQueueConsumer,
} from "./lib/fork-bootstrap.mjs";
import { buildRollbackCheckpoint, isMissingWorkerError, parseActiveDeploymentVersion, parseTimeTravelBookmark } from "./lib/fork-release.mjs";
import { assertSchemaTransition, migrationFilesForDeployment, validateForkMigrationManifest } from "./lib/fork-migrations.mjs";
import { INSTALL_GUARD_TABLE, parseWranglerRows } from "./lib/deploy-safety.mjs";
import { assertSafeDeployArtifact } from "./lib/artifact-safety.mjs";
import {
  assertWranglerDeployIdentity,
  buildWranglerChildEnvironment,
  parseWranglerDeployOutput,
} from "./lib/wrangler-ci-env.mjs";

const root = process.cwd();
const staging = process.argv.includes("--staging");
const baseInstallId = deploymentId(process.env.SMARTZAP_INSTALL_ID);
const workerName = deploymentId(baseInstallId, staging);
const names = deploymentResourceNames(workerName);
const packageJson = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const migrationManifest = validateForkMigrationManifest(root);
const version = String(packageJson.version || "0.0.0");
const commit = gitCommit();
const channel = /-(?:beta)/.test(version) ? "beta" : /-(?:rc)/.test(version) ? "rc" : "stable";
const schemaVersion = String(migrationManifest.schemaVersion);
const release = { version, commit, channel, schemaVersion };
const workDirectory = resolve(root, ".smartzap");
const configPath = resolve(root, "wrangler.fork.generated.json");
const migrationsDirectory = resolve(workDirectory, "migrations", workerName);
const checkpointsDirectory = resolve(workDirectory, "checkpoints");

mkdirSync(migrationsDirectory, { recursive: true });

function runWrangler(args, options = {}) {
  return execFileSync(process.platform === "win32" ? "npx.cmd" : "npx", ["wrangler", ...args], {
    cwd: root,
    encoding: "utf8",
    env: buildWranglerChildEnvironment(process.env, options.environment),
    stdio: options.visible ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"],
  });
}

function gitCommit() {
  return String(process.env.CF_PAGES_COMMIT_SHA || process.env.GITHUB_SHA || execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" })).trim();
}

function isEmptyWorkerShellError(error) {
  const detail = [error?.stderr, error?.stdout, error?.message].filter(Boolean).map(String).join("\n");
  return /has no versions/i.test(detail) && /(?:code:\s*10222|\[code:\s*10222\])/i.test(detail);
}

function ensureD1() {
  const existing = parseD1Databases(runWrangler(["d1", "list", "--json"])).find((database) => database.name === names.database);
  if (existing) return { id: existing.id, created: false };
  runWrangler(["d1", "create", names.database]);
  const created = parseD1Databases(runWrangler(["d1", "list", "--json"])).find((database) => database.name === names.database);
  if (!created?.id) throw new Error("O D1 foi criado, mas não apareceu na listagem estruturada da conta.");
  return { id: created.id, created: true };
}

function listAllQueueNames() {
  const names = [];
  for (let page = 1; page <= 100; page += 1) {
    const output = runWrangler(["queues", "list", "--page", String(page)]);
    const current = parseQueueNames(output);
    if (current.length === 0) break;
    names.push(...current);
  }
  return names;
}

function inspectResourceNames(database) {
  const buckets = r2BucketExists(names.media) ? [names.media] : [];
  const queues = listAllQueueNames();
  return classifyForkResources({ database, buckets, queues, names });
}

function r2BucketExists(name) {
  try {
    const output = runWrangler(["r2", "bucket", "info", name, "--json"]);
    return JSON.parse(output)?.name === name;
  } catch (error) {
    const detail = `${error?.stderr || ""}\n${error?.message || ""}`;
    if (detail.includes("code: 10006") || detail.includes("does not exist")) return false;
    throw error;
  }
}

function activeWorkerVersion() {
  try {
    const output = runWrangler(["deployments", "list", "--name", workerName, "--json"]);
    const deployments = JSON.parse(output);
    if (!Array.isArray(deployments) || deployments.length === 0) return null;
    return parseActiveDeploymentVersion(output);
  } catch (error) {
    if (isMissingWorkerError(error) || /Nenhuma versão ativa a 100%/.test(String(error?.message || error))) return null;
    throw error;
  }
}

function removeEmptyWorkerShell() {
  try {
    const deployments = JSON.parse(runWrangler(["deployments", "list", "--name", workerName, "--json"]));
    if (Array.isArray(deployments) && deployments.length === 0) {
      console.log(`Retomada segura: removendo o script vazio ${workerName} antes do primeiro deploy.`);
      runWrangler(["delete", workerName, "--force"], { visible: true });
    }
  } catch (error) {
    if (!isMissingWorkerError(error)) throw error;
  }
}

function queryD1(sql) {
  const output = runWrangler(["d1", "execute", "DB", "--config", configPath, "--remote", "--command", sql, "--json"]);
  return parseWranglerRows(output);
}

function assertOrPrepareDatabase(created) {
  const tables = queryD1("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name;").map((row) => String(row.name));
  const guardOwner = tables.includes(INSTALL_GUARD_TABLE)
    ? queryD1(`SELECT worker_name FROM ${INSTALL_GUARD_TABLE} WHERE id='singleton' LIMIT 1;`)[0]?.worker_name
    : null;
  const provisionerStatus = tables.includes("setup_installation")
    ? queryD1("SELECT status FROM setup_installation WHERE id=1 LIMIT 1;")[0]?.status
    : null;
  const provisionerBaseline = tables.includes("smartzap_install_migrations")
    ? queryD1("SELECT name FROM smartzap_install_migrations ORDER BY applied_at LIMIT 1;")[0]?.name
    : null;
  const mode = classifyDatabaseOwnership({
    created,
    tables,
    workerName,
    guardOwner,
    provisionerStatus,
    provisionerBaseline,
  });
  if (mode === "bootstrap") {
    queryD1(`CREATE TABLE ${INSTALL_GUARD_TABLE} (id TEXT PRIMARY KEY, worker_name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))); INSERT INTO ${INSTALL_GUARD_TABLE}(id, worker_name) VALUES ('singleton', '${workerName}');`);
    return mode;
  }
  return mode;
}

function adoptProvisionerDatabase(mode) {
  if (mode !== "adopt-provisioner") return;
  const escapedWorker = workerName.replaceAll("'", "''");
  queryD1([
    `CREATE TABLE ${INSTALL_GUARD_TABLE} (id TEXT PRIMARY KEY, worker_name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))` ,
    `INSERT INTO ${INSTALL_GUARD_TABLE}(id,worker_name) VALUES('singleton','${escapedWorker}')`,
    "CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE,applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)",
    "INSERT INTO d1_migrations(name) VALUES('0001_fresh_install.sql')",
    "UPDATE smartzap_release_metadata SET schema_version='1', updated_at=datetime('now') WHERE id='current'",
  ].join("; "));
  console.log("Ledger do provisionador rápido adotado com checkpoint de rollback já capturado.");
}

function ensureR2AndQueues(inventory) {
  const existingQueues = new Set(listAllQueueNames());
  if (!r2BucketExists(names.media)) runWrangler(["r2", "bucket", "create", names.media], { visible: true });
  for (const queue of inventory.requiredQueues) if (!existingQueues.has(queue)) runWrangler(["queues", "create", queue], { visible: true });
}

function inspectOwnedQueueConsumers() {
  return queueConsumerSpecs(names).map((spec) => {
    const consumers = parseQueueConsumers(runWrangler(["queues", "consumer", "list", spec.queue, "--json"]));
    return { spec, consumer: assertOwnedQueueConsumer(spec.queue, consumers, workerName) };
  });
}

function detachOwnedQueueConsumers(reconciliation) {
  for (const { spec, consumer } of reconciliation) {
    if (!consumer) continue;
    console.log(`Retomada idempotente: removendo temporariamente o consumidor próprio de ${spec.queue}.`);
    runWrangler(["queues", "consumer", "worker", "remove", spec.queue, workerName], { visible: true });
  }
}

function addQueueConsumer(spec) {
  const args = [
    "queues", "consumer", "worker", "add", spec.queue, workerName,
    "--batch-size", String(spec.batchSize),
    "--batch-timeout", String(spec.batchTimeout),
    "--message-retries", String(spec.maxRetries),
  ];
  if (spec.deadLetterQueue) args.push("--dead-letter-queue", spec.deadLetterQueue);
  runWrangler(args, { visible: true });
}

function restoreQueueConsumersAfterFailure(reconciliation) {
  const failures = [];
  for (const { spec, consumer: previousConsumer } of reconciliation) {
    if (!previousConsumer) continue;
    try {
      const consumers = parseQueueConsumers(runWrangler(["queues", "consumer", "list", spec.queue, "--json"]));
      const consumer = assertOwnedQueueConsumer(spec.queue, consumers, workerName);
      if (!consumer) {
        console.error(`Recuperação: restaurando consumidor de ${spec.queue} após falha no deploy.`);
        addQueueConsumer(spec);
      }
    } catch (error) {
      failures.push(`${spec.queue}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`Não foi possível restaurar todos os consumidores após a falha: ${failures.join(" | ")}`);
  }
}

function writeMigrationSet({ currentSchema, freshDatabase }) {
  const baseline = readFileSync(resolve(root, "provisioner", "baseline", "0001_fresh_install.sql"), "utf8");
  const baselineHash = createHash("sha256").update(baseline).digest("hex");
  const escaped = (value) => String(value).replaceAll("'", "''");
  const preamble = [
    `CREATE TABLE IF NOT EXISTS ${INSTALL_GUARD_TABLE} (id TEXT PRIMARY KEY, worker_name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));`,
    `INSERT OR IGNORE INTO ${INSTALL_GUARD_TABLE}(id, worker_name) VALUES ('singleton', '${escaped(workerName)}');`,
    "CREATE TABLE smartzap_release_metadata (id TEXT PRIMARY KEY, version TEXT NOT NULL, commit_sha TEXT NOT NULL, schema_version TEXT NOT NULL, channel TEXT NOT NULL, baseline_sha256 TEXT NOT NULL, installed_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));",
    `INSERT INTO smartzap_release_metadata(id,version,commit_sha,schema_version,channel,baseline_sha256) VALUES ('current','bootstrap','bootstrap','${schemaVersion}','bootstrap','${baselineHash}');`,
    "CREATE TABLE IF NOT EXISTS smartzap_release_history (release_key TEXT PRIMARY KEY, version TEXT NOT NULL, commit_sha TEXT NOT NULL, schema_version INTEGER NOT NULL, channel TEXT NOT NULL CHECK (channel IN ('stable','rc','beta')), transition TEXT NOT NULL CHECK (transition IN ('install','upgrade')), previous_version TEXT, recorded_at TEXT NOT NULL DEFAULT (datetime('now')));",
    "CREATE INDEX IF NOT EXISTS idx_smartzap_release_history_recorded_at ON smartzap_release_history(recorded_at DESC);",
  ].join("\n");
  rmSync(migrationsDirectory, { recursive: true, force: true });
  mkdirSync(migrationsDirectory, { recursive: true });
  const selected = migrationFilesForDeployment({ currentSchema, freshDatabase, manifest: migrationManifest });
  for (const migration of selected) {
    if (migration.file === "0001_fresh_install.sql") {
      writeFileSync(join(migrationsDirectory, migration.file), `${preamble}\n${baseline.trim()}\n`);
    } else {
      writeFileSync(join(migrationsDirectory, migration.file), readFileSync(migration.path));
    }
  }
}

function currentDatabaseSchema() {
  const metadataTable = queryD1("SELECT name FROM sqlite_schema WHERE type='table' AND name='smartzap_release_metadata' LIMIT 1;")[0]?.name;
  if (metadataTable !== "smartzap_release_metadata") return 0;
  return Number(queryD1("SELECT schema_version FROM smartzap_release_metadata WHERE id='current' LIMIT 1;")[0]?.schema_version || 0);
}

function captureRollbackCheckpoint(d1Created) {
  if (d1Created) return null;
  const metadataTable = queryD1("SELECT name FROM sqlite_schema WHERE type='table' AND name='smartzap_release_metadata' LIMIT 1;")[0];
  if (!metadataTable) return null;
  const currentRow = queryD1("SELECT version, commit_sha, schema_version, channel FROM smartzap_release_metadata WHERE id='current' LIMIT 1;")[0];
  if (!currentRow) return null;
  const current = {
    version: currentRow.version,
    commit: currentRow.commit_sha,
    schemaVersion: currentRow.schema_version,
    channel: currentRow.channel,
  };
  if (current.version === version && current.commit === commit && String(current.schemaVersion) === schemaVersion) return null;
  const versionId = activeWorkerVersion();
  if (!versionId) {
    console.log(`Retomada segura: ${workerName} ainda não possui runtime; não há versão anterior para checkpoint.`);
    return null;
  }
  const bookmark = parseTimeTravelBookmark(runWrangler(["d1", "time-travel", "info", names.database, "--json"]));
  const checkpoint = buildRollbackCheckpoint({ workerName, databaseName: names.database, bookmark, versionId, fromRelease: current, toRelease: release });
  mkdirSync(checkpointsDirectory, { recursive: true });
  const checkpointPath = join(checkpointsDirectory, `${workerName}-${Date.now()}.json`);
  writeFileSync(checkpointPath, `${JSON.stringify(checkpoint, null, 2)}\n`, { mode: 0o600 });
  console.log(`Checkpoint de rollback salvo em ${checkpointPath}.`);
  return checkpointPath;
}

function applyMigrations() {
  const metadataTable = queryD1("SELECT name FROM sqlite_schema WHERE type='table' AND name='smartzap_release_metadata' LIMIT 1;")[0]?.name;
  const current = metadataTable === "smartzap_release_metadata"
    ? queryD1("SELECT version, commit_sha, schema_version, channel FROM smartzap_release_metadata WHERE id='current' LIMIT 1;")[0]
    : null;
  const currentSchema = Number(current?.schema_version || 0);
  assertSchemaTransition({ currentSchema, targetSchema: migrationManifest.schemaVersion, manifest: migrationManifest });
  runWrangler(["d1", "migrations", "apply", "DB", "--config", configPath, "--remote"], { visible: true });
  const escaped = (value) => String(value).replaceAll("'", "''");
  const table = queryD1("SELECT name FROM sqlite_schema WHERE type='table' AND name='smartzap_release_history' LIMIT 1;")[0]?.name;
  if (migrationManifest.schemaVersion >= 2 && table !== "smartzap_release_history") throw new Error("Postcheck falhou: histórico de releases ausente após a migration.");
  if (migrationManifest.schemaVersion >= 3) {
    const legacyMarker = queryD1("SELECT name FROM d1_migrations WHERE name='0035_status_event_reconciliation.sql' LIMIT 1;")[0]?.name;
    if (legacyMarker) throw new Error("Postcheck falhou: marcador sintético 0035 permaneceu no ledger público.");
    const publicLedger = queryD1("SELECT name FROM d1_migrations WHERE name IN ('0001_fresh_install.sql','0002_release_history.sql','0003_repair_legacy_status_marker.sql') ORDER BY name;").map((row) => row.name);
    const ledgerSignature = publicLedger.join(",");
    const validFoundationLedgers = new Set([
      "0001_fresh_install.sql",
      "0001_fresh_install.sql,0002_release_history.sql,0003_repair_legacy_status_marker.sql",
    ]);
    if (!validFoundationLedgers.has(ledgerSignature)) {
      throw new Error("Postcheck falhou: ledger público incompleto após a reparação.");
    }
  }
  const transition = current?.version && current.version !== "bootstrap" ? "upgrade" : "install";
  const releaseKey = `${version}@${commit}`;
  queryD1(`INSERT OR IGNORE INTO smartzap_release_history(release_key,version,commit_sha,schema_version,channel,transition,previous_version) VALUES('${escaped(releaseKey)}','${escaped(version)}','${escaped(commit)}',${Number(schemaVersion)},'${escaped(channel)}','${transition}',${current?.version && current.version !== "bootstrap" ? `'${escaped(current.version)}'` : "NULL"});`);
  queryD1(`UPDATE smartzap_release_metadata SET version='${escaped(version)}', commit_sha='${escaped(commit)}', schema_version='${escaped(schemaVersion)}', channel='${escaped(channel)}', updated_at=datetime('now') WHERE id='current';`);
  const postcheck = queryD1("SELECT version, commit_sha, schema_version FROM smartzap_release_metadata WHERE id='current' LIMIT 1;")[0];
  if (postcheck?.version !== version || postcheck?.commit_sha !== commit || String(postcheck?.schema_version) !== schemaVersion) {
    throw new Error("Postcheck falhou: identidade da release não corresponde ao schema aplicado.");
  }
}

function deploy(secrets) {
  assertSafeDeployArtifact(resolve(root, "dist"));
  const secretPath = secrets ? join(tmpdir(), `smartzap-secrets-${crypto.randomUUID()}.json`) : null;
  const outputPath = join(tmpdir(), `smartzap-deploy-${crypto.randomUUID()}.json`);
  try {
    if (secretPath) writeFileSync(secretPath, JSON.stringify(secrets), { mode: 0o600 });
    if (process.env.WRANGLER_CI_OVERRIDE_NAME && process.env.WRANGLER_CI_OVERRIDE_NAME !== workerName) {
      console.log(`Override de nome do Workers Builds neutralizado; alvo autorizado: ${workerName}.`);
    }
    removeEmptyWorkerShell();
    const consumers = inspectOwnedQueueConsumers();
    try {
      detachOwnedQueueConsumers(consumers);
      const deployArgs = ["deploy", "--name", workerName, "--config", configPath];
      if (secretPath) deployArgs.push("--secrets-file", secretPath);
      deployArgs.push("--keep-vars", "--message", `SmartZap ${version} (${commit.slice(0, 12)})`, "--tag", version.replace(/[^a-zA-Z0-9_-]/g, "-"));
      const deployOptions = { visible: true, environment: { WRANGLER_OUTPUT_FILE_PATH: outputPath } };
      try {
        runWrangler(deployArgs, deployOptions);
      } catch (error) {
        if (!isEmptyWorkerShellError(error) || activeWorkerVersion()) throw error;
        console.log(`Retomada segura: removendo o script vazio ${workerName} antes de repetir o primeiro deploy.`);
        runWrangler(["delete", workerName, "--force"], { visible: true });
        runWrangler(deployArgs, deployOptions);
      }
    } catch (error) {
      restoreQueueConsumersAfterFailure(consumers);
      throw error;
    }
    const deployed = assertWranglerDeployIdentity(parseWranglerDeployOutput(readFileSync(outputPath, "utf8")), workerName);
    console.log(`Identidade do deploy confirmada: ${deployed.worker_name} @ ${deployed.version_id}.`);
  } finally {
    if (secretPath) rmSync(secretPath, { force: true });
    rmSync(outputPath, { force: true });
  }
}

async function confirmScheduledTrigger() {
  let accountId = process.env.CLOUDFLARE_ACCOUNT_ID || process.env.CF_ACCOUNT_ID;
  if (!accountId) {
    const identity = JSON.parse(runWrangler(["whoami", "--json"]));
    if (identity.accounts?.length === 1) accountId = identity.accounts[0].id;
  }
  if (!accountId) throw new Error("Informe CLOUDFLARE_ACCOUNT_ID para confirmar o agendamento na conta correta.");
  const auth = JSON.parse(runWrangler(["auth", "token", "--json"]));
  const headers = auth.type === "api_key"
    ? { "X-Auth-Key": auth.key, "X-Auth-Email": auth.email }
    : { Authorization: `Bearer ${auth.token}` };
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/workers/scripts/${encodeURIComponent(workerName)}/schedules`, {
    headers,
    signal: AbortSignal.timeout(30_000),
  });
  const payload = await response.json();
  if (!response.ok || payload.success !== true || !payload.result?.schedules?.some((schedule) => schedule.cron === "*/15 * * * *")) {
    throw new Error("Agendamento não confirmado na Cloudflare. Confira Cron Triggers do Worker: */15 * * * *. Execute novamente a instalação após corrigir; os recursos existentes foram preservados.");
  }
  queryD1(
    "INSERT INTO setup_checks(id,status,detail,checked_at) VALUES('cron_config','passed','trigger agendado confirmado após o deploy',datetime('now')) ON CONFLICT(id) DO UPDATE SET status='passed',detail=excluded.detail,checked_at=excluded.checked_at;",
  );
}

try {
  const existingDatabase = parseD1Databases(runWrangler(["d1", "list", "--json"])).find((database) => database.name === names.database);
  const secretInputs = resolveSecretInputs(process.env, Boolean(existingDatabase) && Boolean(activeWorkerVersion()));
  const inventory = inspectResourceNames(existingDatabase);
  const d1 = ensureD1();
  const template = readFileSync(resolve(root, "wrangler.jsonc"), "utf8");
  writeFileSync(configPath, buildForkWrangler(template, { workerName, databaseId: d1.id, migrationsDir: `.smartzap/migrations/${workerName}`, release }));
  const databaseMode = assertOrPrepareDatabase(d1.created);
  writeMigrationSet({ currentSchema: currentDatabaseSchema(), freshDatabase: d1.created });
  ensureR2AndQueues(inventory);
  captureRollbackCheckpoint(d1.created);
  adoptProvisionerDatabase(databaseMode);
  applyMigrations();
  deploy(secretInputs.secrets);
  await confirmScheduledTrigger();
  console.log(`SmartZap ${version} publicado como ${workerName}. Abra a URL do Worker e conclua /setup.`);
} catch (error) {
  console.error(`Instalação interrompida com segurança: ${error instanceof Error ? error.message : String(error)}`);
  console.error("Os recursos já criados foram preservados para retomada com o mesmo SMARTZAP_INSTALL_ID.");
  process.exitCode = 1;
} finally {
  rmSync(configPath, { force: true });
}
