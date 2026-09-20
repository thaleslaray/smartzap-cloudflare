import {
  INITIAL_ACTIVE_AI_CAPABILITIES,
  SMARTZAP_AI_CONTRACT_VERSION,
  aiHomologationReportSchema,
  aiCapabilityHomologationReportSchema,
  aiModelDescriptorSchema,
  type AiCapability,
  type AiHomologationReport,
  type AiCapabilityHomologationReport,
  type AiModelCatalogSource,
  type AiModelCostTier,
  type AiModelDescriptor,
  type AiModelStatus,
  type AiProvider,
} from "../ai/contract";
import {
  AI_CAPABILITY_HOMOLOGATION,
  AI_RELEASE_HOMOLOGATION,
  capabilityHomologationFingerprints,
  assertCapabilityHomologationMatchesRelease,
  assertHomologationMatchesRelease,
} from "../ai/release-contract";

type ModelRow = {
  model_key: string;
  provider: AiProvider;
  model_id: string;
  display_name: string;
  status: AiModelDescriptor["status"];
  capabilities_json: string;
  contract_version: string;
  last_homologated_at: string | null;
  contract_fingerprint: string | null;
  corpus_fingerprint: string | null;
  prompt_fingerprint: string | null;
  rejection_reason: string | null;
  catalog_source: AiModelCatalogSource;
  cost_tier: AiModelCostTier;
  input_price_per_million_usd: number | null;
  output_price_per_million_usd: number | null;
  lifecycle_checked_at: string | null;
  planned_deprecation_at: string | null;
  last_seen_at: string | null;
  missing_observations: number;
};

type CapabilityHomologationRow = {
  id: string;
  model_key: string;
  capability: AiCapability;
  status: "passed" | "failed";
  scenarios: number;
  attempts_per_scenario: number;
  passed_runs: number;
  failed_runs: number;
  contract_fingerprint: string;
  corpus_fingerprint: string;
  prompt_fingerprint: string;
  evidence_fingerprint: string;
  completed_at: string;
};

export type AiCapabilityHomologationState = {
  id: string;
  modelKey: string;
  capability: AiCapability;
  status: "passed" | "failed";
  scenarios: number;
  attemptsPerScenario: number;
  passedRuns: number;
  failedRuns: number;
  contractFingerprint: string;
  corpusFingerprint: string;
  promptFingerprint: string;
  evidenceFingerprint: string;
  completedAt: string;
};

function decodeCapabilityHomologation(
  row: CapabilityHomologationRow,
): AiCapabilityHomologationState {
  return {
    id: row.id,
    modelKey: row.model_key,
    capability: row.capability,
    status: row.status,
    scenarios: row.scenarios,
    attemptsPerScenario: row.attempts_per_scenario,
    passedRuns: row.passed_runs,
    failedRuns: row.failed_runs,
    contractFingerprint: row.contract_fingerprint,
    corpusFingerprint: row.corpus_fingerprint,
    promptFingerprint: row.prompt_fingerprint,
    evidenceFingerprint: row.evidence_fingerprint,
    completedAt: normalizeD1Timestamp(row.completed_at)!,
  };
}

export type AiModelSelection = {
  primary: AiModelDescriptor;
  fallback: AiModelDescriptor | null;
  reasoningEffort: AiReasoningEffort;
  executionBackend: AiExecutionBackend;
};

export type AiReasoningEffort = "low" | "medium" | "high";
export type AiExecutionBackend = "codex_hub" | "openai_byok";

export type AiModelSelectionIssue =
  | "selection_missing"
  | "primary_unavailable"
  | "fallback_unavailable";

/**
 * Estado operacional esperado durante uma migração ou troca de catálogo.
 *
 * A execução de IA continua fail-closed, mas endpoints de diagnóstico podem
 * distinguir essa situação de uma falha interna real sem depender do texto da
 * mensagem de erro.
 */
export class AiModelSelectionUnavailableError extends Error {
  readonly name = "AiModelSelectionUnavailableError";

  constructor(readonly issue: AiModelSelectionIssue) {
    super({
      selection_missing: "seleção global de IA ausente",
      primary_unavailable: "modelo principal de IA indisponível",
      fallback_unavailable: "modelo fallback de IA indisponível",
    }[issue]);
  }
}

export type AiModelSelectionState = {
  primary: AiModelDescriptor | null;
  fallback: AiModelDescriptor | null;
  primaryModelKey: string;
  fallbackModelKey: string | null;
  reasoningEffort: AiReasoningEffort;
  executionBackend: AiExecutionBackend;
  alerts: Array<{
    modelKey: string;
    role: "primary" | "fallback";
    status: AiModelStatus | "missing" | "stale_contract";
    message: string;
  }>;
};

export type AiCatalogCandidateInput = {
  provider: AiProvider;
  modelId: string;
  displayName: string;
  capabilities: AiCapability[];
  catalogSource?: AiModelCatalogSource;
  costTier?: AiModelCostTier;
  inputPricePerMillionUsd?: number | null;
  outputPricePerMillionUsd?: number | null;
  plannedDeprecationAt?: string | null;
  observedAt?: string;
};

/**
 * A primeira interface usa uma seleção global para Inbox e RAG. Enquanto não
 * existir seleção por perfil, um modelo precisa cumprir todo o escopo ativo;
 * aprovar somente conversa não pode quebrar grounding silenciosamente.
 */
export function supportsGlobalAiSelection(model: AiModelDescriptor): boolean {
  return model.status === "available"
    && model.contractFingerprint === AI_RELEASE_HOMOLOGATION.fingerprints.contract
    && model.corpusFingerprint === AI_RELEASE_HOMOLOGATION.fingerprints.corpus
    && model.promptFingerprint === AI_RELEASE_HOMOLOGATION.fingerprints.prompt
    && INITIAL_ACTIVE_AI_CAPABILITIES.every((capability) =>
      model.capabilities.includes(capability));
}

function decodeModel(row: ModelRow): AiModelDescriptor {
  let capabilities: unknown;
  try {
    capabilities = JSON.parse(row.capabilities_json);
  } catch {
    throw new Error(`catálogo de IA corrompido: ${row.model_key}`);
  }
  return aiModelDescriptorSchema.parse({
    key: row.model_key,
    provider: row.provider,
    modelId: row.model_id,
    displayName: row.display_name,
    status: row.status,
    capabilities,
    contractVersion: row.contract_version,
    lastHomologatedAt: normalizeD1Timestamp(row.last_homologated_at),
    contractFingerprint: row.contract_fingerprint,
    corpusFingerprint: row.corpus_fingerprint,
    promptFingerprint: row.prompt_fingerprint,
    rejectionReason: row.rejection_reason,
    catalogSource: row.catalog_source,
    costTier: row.cost_tier,
    inputPricePerMillionUsd: row.input_price_per_million_usd,
    outputPricePerMillionUsd: row.output_price_per_million_usd,
    lifecycleCheckedAt: normalizeD1Timestamp(row.lifecycle_checked_at),
    plannedDeprecationAt: normalizeD1Timestamp(row.planned_deprecation_at),
    lastSeenAt: normalizeD1Timestamp(row.last_seen_at),
  });
}

function normalizeD1Timestamp(value: string | null): string | null {
  if (!value) return null;
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)
    ? value
    : `${value.replace(" ", "T")}Z`;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime()))
    throw new Error("catálogo de IA contém data de homologação inválida");
  return parsed.toISOString();
}

function rowSelect(alias = "m") {
  return `${alias}.model_key, ${alias}.provider, ${alias}.model_id,
    ${alias}.display_name, ${alias}.status, ${alias}.capabilities_json,
    ${alias}.contract_version, ${alias}.last_homologated_at,
    ${alias}.contract_fingerprint, ${alias}.corpus_fingerprint,
    ${alias}.prompt_fingerprint, ${alias}.rejection_reason,
    ${alias}.catalog_source, ${alias}.cost_tier,
    ${alias}.input_price_per_million_usd,
    ${alias}.output_price_per_million_usd,
    ${alias}.lifecycle_checked_at, ${alias}.planned_deprecation_at,
    ${alias}.last_seen_at, ${alias}.missing_observations`;
}

function lifecycleMessage(model: AiModelDescriptor | null, role: "primary" | "fallback") {
  const label = role === "primary" ? "principal" : "fallback";
  if (!model) return `O modelo ${label} não existe mais no catálogo.`;
  if (!supportsGlobalAiSelection(model)) {
    if (model.status === "deprecated")
      return `O modelo ${label} foi descontinuado e precisa ser substituído após nova homologação.`;
    if (model.status === "unavailable")
      return `O modelo ${label} está indisponível; o SmartZap não trocará de modelo silenciosamente.`;
    return `O modelo ${label} não pertence à homologação desta versão.`;
  }
  return null;
}

export function aiModelsDb(db: D1Database) {
  return {
    async list(includeHidden = false): Promise<AiModelDescriptor[]> {
      const where = includeHidden
        ? ""
        : "WHERE m.status IN ('available', 'deprecated', 'unavailable')";
      const rows = (
        await db.prepare(
          `SELECT ${rowSelect()} FROM ai_model_catalog m ${where}
           ORDER BY CASE m.status WHEN 'available' THEN 0 ELSE 1 END,
                    m.provider, m.display_name`,
        ).all<ModelRow>()
      ).results;
      return rows.map(decodeModel);
    },

    async get(modelKey: string): Promise<AiModelDescriptor | null> {
      const row = await db.prepare(
        `SELECT ${rowSelect()} FROM ai_model_catalog m WHERE m.model_key=?1`,
      ).bind(modelKey).first<ModelRow>();
      return row ? decodeModel(row) : null;
    },

    async selection(): Promise<AiModelSelection> {
      const row = await db.prepare(
        `SELECT primary_model_key, fallback_model_key, reasoning_effort, execution_backend
         FROM ai_model_selection WHERE scope='global'`,
      ).first<{ primary_model_key: string; fallback_model_key: string | null; reasoning_effort: AiReasoningEffort; execution_backend: AiExecutionBackend }>();
      if (!row) throw new AiModelSelectionUnavailableError("selection_missing");
      const primary = await this.get(row.primary_model_key);
      const fallback = row.fallback_model_key
        ? await this.get(row.fallback_model_key)
        : null;
      if (!primary || !supportsGlobalAiSelection(primary))
        throw new AiModelSelectionUnavailableError("primary_unavailable");
      if (fallback && !supportsGlobalAiSelection(fallback))
        throw new AiModelSelectionUnavailableError("fallback_unavailable");
      return { primary, fallback, reasoningEffort: row.reasoning_effort, executionBackend: row.execution_backend };
    },

    async selectionState(): Promise<AiModelSelectionState> {
      const row = await db.prepare(
        `SELECT primary_model_key, fallback_model_key, reasoning_effort, execution_backend
         FROM ai_model_selection WHERE scope='global'`,
      ).first<{ primary_model_key: string; fallback_model_key: string | null; reasoning_effort: AiReasoningEffort; execution_backend: AiExecutionBackend }>();
      if (!row) throw new Error("seleção global de IA ausente");
      const [primary, fallback] = await Promise.all([
        this.get(row.primary_model_key),
        row.fallback_model_key ? this.get(row.fallback_model_key) : Promise.resolve(null),
      ]);
      const alerts: AiModelSelectionState["alerts"] = [];
      for (const [role, model, modelKey] of [
        ["primary", primary, row.primary_model_key],
        ["fallback", fallback, row.fallback_model_key],
      ] as const) {
        if (!modelKey) continue;
        const message = lifecycleMessage(model, role);
        if (!message) continue;
        alerts.push({
          modelKey,
          role,
          status: model
            ? (model.status === "available" ? "stale_contract" : model.status)
            : "missing",
          message,
        });
      }
      return {
        primary,
        fallback,
        primaryModelKey: row.primary_model_key,
        fallbackModelKey: row.fallback_model_key,
        reasoningEffort: row.reasoning_effort,
        executionBackend: row.execution_backend,
        alerts,
      };
    },

    async setSelection(
      primaryModelKey: string,
      fallbackModelKey: string | null,
      reasoningEffort: AiReasoningEffort = "low",
      executionBackend: AiExecutionBackend = "codex_hub",
    ): Promise<boolean> {
      if (primaryModelKey === fallbackModelKey) return false;
      const [primary, fallback] = await Promise.all([
        this.get(primaryModelKey),
        fallbackModelKey ? this.get(fallbackModelKey) : Promise.resolve(null),
      ]);
      if (!primary || !supportsGlobalAiSelection(primary)) return false;
      if (fallback && !supportsGlobalAiSelection(fallback)) return false;
      const result = await db.prepare(
        `UPDATE ai_model_selection
         SET primary_model_key=?1, fallback_model_key=?2, reasoning_effort=?3,
             execution_backend=?4,
             updated_at=datetime('now')
         WHERE scope='global'
           AND EXISTS (
             SELECT 1 FROM ai_model_catalog
             WHERE model_key=?1 AND status='available'
           )
           AND (
             ?2 IS NULL OR EXISTS (
               SELECT 1 FROM ai_model_catalog
               WHERE model_key=?2 AND status='available'
             )
           )`,
      ).bind(primaryModelKey, fallbackModelKey, reasoningEffort, executionBackend).run();
      return result.meta.changes === 1;
    },

    async upsertCandidate(input: AiCatalogCandidateInput): Promise<void> {
      const key = `${input.provider}:${input.modelId}`;
      const observedAt = input.observedAt ?? new Date().toISOString();
      await db.prepare(
        `INSERT INTO ai_model_catalog (
           model_key,provider,model_id,display_name,status,capabilities_json,
           contract_version,catalog_source,cost_tier,
           input_price_per_million_usd,output_price_per_million_usd,
           lifecycle_checked_at,planned_deprecation_at,last_seen_at,
           missing_observations
         ) VALUES (?1,?2,?3,?4,'candidate',?5,?6,?7,?8,?9,?10,?11,?12,?11,0)
         ON CONFLICT(model_key) DO UPDATE SET
           display_name=excluded.display_name,
           capabilities_json=CASE
             WHEN ai_model_catalog.status='candidate'
             THEN excluded.capabilities_json
             ELSE ai_model_catalog.capabilities_json
           END,
           catalog_source=excluded.catalog_source,
           cost_tier=excluded.cost_tier,
           input_price_per_million_usd=excluded.input_price_per_million_usd,
           output_price_per_million_usd=excluded.output_price_per_million_usd,
           lifecycle_checked_at=excluded.lifecycle_checked_at,
           planned_deprecation_at=excluded.planned_deprecation_at,
           last_seen_at=excluded.last_seen_at,
           missing_observations=0,
           updated_at=datetime('now')`,
      ).bind(
        key,
        input.provider,
        input.modelId,
        input.displayName,
        JSON.stringify([...new Set(input.capabilities)]),
        SMARTZAP_AI_CONTRACT_VERSION,
        input.catalogSource ?? "release_manifest",
        input.costTier ?? "unknown",
        input.inputPricePerMillionUsd ?? null,
        input.outputPricePerMillionUsd ?? null,
        observedAt,
        input.plannedDeprecationAt ?? null,
      ).run();
    },

    async recordLifecycle(input: {
      modelKey: string;
      status: AiModelStatus;
      reason: string;
      source: AiModelCatalogSource;
      observedAt: string;
      plannedDeprecationAt?: string | null;
      missingObservations?: number;
    }): Promise<boolean> {
      const current = await this.get(input.modelKey);
      if (!current) return false;
      const changed = current.status !== input.status;
      const statements = [];
      if (changed)
        statements.push(db.prepare(
          `INSERT INTO ai_model_lifecycle_events (
             id,model_key,from_status,to_status,reason,source,observed_at
           ) VALUES (?1,?2,?3,?4,?5,?6,?7)`,
        ).bind(
          crypto.randomUUID(),
          input.modelKey,
          current.status,
          input.status,
          input.reason,
          input.source,
          input.observedAt,
        ));
      statements.push(db.prepare(
        `UPDATE ai_model_catalog SET status=?2,lifecycle_checked_at=?3,
           planned_deprecation_at=COALESCE(?4,planned_deprecation_at),
           missing_observations=COALESCE(?5,missing_observations),
           updated_at=datetime('now') WHERE model_key=?1`,
      ).bind(
        input.modelKey,
        input.status,
        input.observedAt,
        input.plannedDeprecationAt ?? null,
        input.missingObservations ?? null,
      ));
      await db.batch(statements);
      return changed;
    },

    async workersAiTracked(): Promise<Array<AiModelDescriptor & { missingObservations: number }>> {
      const rows = (await db.prepare(
        `SELECT ${rowSelect()} FROM ai_model_catalog m
         WHERE m.catalog_source='workers_ai_api'`,
      ).all<ModelRow>()).results;
      return rows.map((row) => ({ ...decodeModel(row), missingObservations: row.missing_observations }));
    },

    async recordHomologation(
      id: string,
      report: AiHomologationReport,
    ): Promise<void> {
      const valid = aiHomologationReportSchema.parse(report);
      assertHomologationMatchesRelease(valid);
      const candidate = await this.get(valid.modelKey);
      if (!candidate)
        throw new Error("modelo candidato não encontrado no catálogo");
      if (candidate.contractVersion !== valid.contractVersion)
        throw new Error("versão do contrato não corresponde ao modelo candidato");
      const status = valid.status === "passed" ? "available" : "rejected";
      const rejectionReason = valid.status === "failed"
        ? `${valid.failedRuns} de ${valid.scenarios * valid.attemptsPerScenario} execuções falharam`
        : null;
      const capabilityStatements = valid.capabilities
        .filter((capability) => capability === "TEXT_BASIC" || capability === "GROUNDING")
        .map((capability) => db.prepare(
          `INSERT INTO ai_model_capability_homologations (
             id,model_key,capability,status,scenarios,attempts_per_scenario,
             passed_runs,failed_runs,contract_fingerprint,corpus_fingerprint,
             prompt_fingerprint,evidence_fingerprint,completed_at
           ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)`,
        ).bind(
          `${id}:${capability}`,
          valid.modelKey,
          capability,
          valid.status,
          valid.scenarios,
          valid.attemptsPerScenario,
          valid.passedRuns,
          valid.failedRuns,
          valid.contractFingerprint,
          valid.corpusFingerprint,
          valid.promptFingerprint,
          valid.contractFingerprint,
          valid.completedAt,
        ));
      const currentAdvancedCapabilities = valid.status === "passed"
        ? (await this.listCapabilityHomologations(valid.modelKey))
          .filter((homologation) =>
            homologation.status === "passed"
            && AI_CAPABILITY_HOMOLOGATION.capabilities.includes(
              homologation.capability as (typeof AI_CAPABILITY_HOMOLOGATION.capabilities)[number],
            )
            && homologation.scenarios === AI_CAPABILITY_HOMOLOGATION.scenarios
            && homologation.attemptsPerScenario === AI_CAPABILITY_HOMOLOGATION.attemptsPerScenario
            && homologation.contractFingerprint
              === capabilityHomologationFingerprints(homologation.capability).contract
            && homologation.corpusFingerprint
              === capabilityHomologationFingerprints(homologation.capability).corpus
            && homologation.promptFingerprint
              === capabilityHomologationFingerprints(homologation.capability).prompt
          )
          .map((homologation) => homologation.capability)
        : [];
      const effectiveCapabilities = [
        ...new Set([...valid.capabilities, ...currentAdvancedCapabilities]),
      ];
      await db.batch([
        db.prepare(
          `INSERT INTO ai_model_homologations (
             id,model_key,status,scenarios,attempts_per_scenario,passed_runs,
             failed_runs,contract_fingerprint,corpus_fingerprint,
             prompt_fingerprint,completed_at
           ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)`,
        ).bind(
          id,
          valid.modelKey,
          valid.status,
          valid.scenarios,
          valid.attemptsPerScenario,
          valid.passedRuns,
          valid.failedRuns,
          valid.contractFingerprint,
          valid.corpusFingerprint,
          valid.promptFingerprint,
          valid.completedAt,
        ),
        db.prepare(
          `UPDATE ai_model_catalog SET
             status=?2,
             capabilities_json=?3,
             last_homologated_at=?4,
             contract_fingerprint=?5,
             corpus_fingerprint=?6,
             prompt_fingerprint=?7,
             rejection_reason=?8,
             updated_at=datetime('now')
           WHERE model_key=?1`,
        ).bind(
          valid.modelKey,
          status,
          JSON.stringify(effectiveCapabilities),
          valid.completedAt,
          valid.contractFingerprint,
          valid.corpusFingerprint,
          valid.promptFingerprint,
          rejectionReason,
        ),
        ...capabilityStatements,
      ]);
    },

    async listCapabilityHomologations(
      modelKey?: string,
    ): Promise<AiCapabilityHomologationState[]> {
      const rows = (await db.prepare(
        `SELECT h.id,h.model_key,h.capability,h.status,h.scenarios,
                h.attempts_per_scenario,h.passed_runs,h.failed_runs,
                h.contract_fingerprint,h.corpus_fingerprint,
                h.prompt_fingerprint,h.evidence_fingerprint,h.completed_at
         FROM ai_model_capability_homologations h
         WHERE (?1 IS NULL OR h.model_key=?1)
           AND NOT EXISTS (
             SELECT 1 FROM ai_model_capability_homologations newer
             WHERE newer.model_key=h.model_key
               AND newer.capability=h.capability
               AND (
                 newer.completed_at>h.completed_at OR
                 (newer.completed_at=h.completed_at AND newer.created_at>h.created_at)
               )
           )
         ORDER BY h.model_key,h.capability`,
      ).bind(modelKey ?? null).all<CapabilityHomologationRow>()).results;
      return rows.map(decodeCapabilityHomologation);
    },

    async recordCapabilityHomologation(
      id: string,
      report: AiCapabilityHomologationReport,
    ): Promise<void> {
      const valid = aiCapabilityHomologationReportSchema.parse(report);
      assertCapabilityHomologationMatchesRelease(valid);
      const candidate = await this.get(valid.modelKey);
      if (!candidate)
        throw new Error("modelo candidato não encontrado no catálogo");
      if (candidate.contractVersion !== valid.contractVersion)
        throw new Error("versão do contrato não corresponde ao modelo candidato");

      const capabilities = new Set(candidate.capabilities);
      if (valid.status === "passed") capabilities.add(valid.capability);
      else capabilities.delete(valid.capability);

      await db.batch([
        db.prepare(
          `INSERT INTO ai_model_capability_homologations (
             id,model_key,capability,status,scenarios,attempts_per_scenario,
             passed_runs,failed_runs,contract_fingerprint,corpus_fingerprint,
             prompt_fingerprint,evidence_fingerprint,completed_at
           ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)`,
        ).bind(
          id,
          valid.modelKey,
          valid.capability,
          valid.status,
          valid.scenarios,
          valid.attemptsPerScenario,
          valid.passedRuns,
          valid.failedRuns,
          valid.contractFingerprint,
          valid.corpusFingerprint,
          valid.promptFingerprint,
          valid.evidenceFingerprint,
          valid.completedAt,
        ),
        db.prepare(
          `UPDATE ai_model_catalog
           SET capabilities_json=?2,updated_at=datetime('now')
           WHERE model_key=?1`,
        ).bind(valid.modelKey, JSON.stringify([...capabilities])),
      ]);
    },
  };
}
