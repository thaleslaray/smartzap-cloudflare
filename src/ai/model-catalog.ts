import { aiModelsDb, type AiCatalogCandidateInput } from "../db/ai-models";

/**
 * Catálogo deliberadamente pequeno. Descoberta de provider não libera modelo
 * em produção: cada ID exato entra como candidato e só fica selecionável após
 * a matriz de homologação da release atual.
 */
const openAiManifest: readonly AiCatalogCandidateInput[] = [
  {
    provider: "openai",
    modelId: "openai/gpt-5.6-sol",
    displayName: "GPT-5.6 Sol — OpenAI",
    capabilities: ["TEXT_BASIC", "GROUNDING"],
    catalogSource: "release_manifest",
    costTier: "high",
  },
  {
    provider: "openai",
    modelId: "openai/gpt-5.6-terra",
    displayName: "GPT-5.6 Terra — OpenAI",
    capabilities: ["TEXT_BASIC", "GROUNDING"],
    catalogSource: "release_manifest",
    costTier: "medium",
  },
  {
    provider: "openai",
    modelId: "openai/gpt-5.6-luna",
    displayName: "GPT-5.6 Luna — OpenAI",
    capabilities: ["TEXT_BASIC", "GROUNDING"],
    catalogSource: "release_manifest",
    costTier: "low",
  },
] as const;

export type AiCatalogReconciliation = {
  manifestCandidates: number;
  workersAiObserved: 0;
  lifecycleChanges: 0;
  unavailable: 0;
  remote: "skipped";
};

export async function reconcileAiModelCatalog(
  env: Env,
  options: { observedAt?: string } = {},
): Promise<AiCatalogReconciliation> {
  const observedAt = options.observedAt ?? new Date().toISOString();
  const db = aiModelsDb(env.DB);
  for (const candidate of openAiManifest)
    await db.upsertCandidate({ ...candidate, observedAt });

  return {
    manifestCandidates: openAiManifest.length,
    workersAiObserved: 0,
    lifecycleChanges: 0,
    unavailable: 0,
    remote: "skipped",
  };
}

export const AI_EXTERNAL_MODEL_MANIFEST = openAiManifest;
