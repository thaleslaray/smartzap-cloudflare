import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { validateForkMigrationManifest } from "./lib/fork-migrations.mjs";

const packageJson = JSON.parse(readFileSync(resolve("package.json"), "utf8"));
const packageVersion = String(packageJson.version ?? "").trim();
const stagingConfigPath = resolve("config/wrangler.staging.jsonc");
const publicConfigPath = resolve("wrangler.jsonc");
const releaseConfigPath = existsSync(stagingConfigPath) ? stagingConfigPath : publicConfigPath;
const releaseConfig = readFileSync(releaseConfigPath, "utf8");
const configuredVersion = releaseConfig.match(/"SMARTZAP_VERSION"\s*:\s*"([^"]+)"/)?.[1]?.trim() ?? "";
if (!packageVersion || packageVersion !== configuredVersion) {
  throw new Error(
    `Identidade de release divergente: package=${packageVersion || "ausente"}, configuração=${configuredVersion || "ausente"} (${releaseConfigPath}).`,
  );
}

const metadata = validateForkMigrationManifest(process.cwd());
console.log(JSON.stringify({
  ok: true,
  packageVersion,
  configuredVersion,
  configuration: existsSync(stagingConfigPath) ? "staging" : "public",
  schemaVersion: metadata.schemaVersion,
  migrations: metadata.migrations.map((migration) => ({ file: migration.file, sha256: migration.actualSha256 })),
}, null, 2));
