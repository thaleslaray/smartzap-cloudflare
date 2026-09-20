import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { AI_EXTERNAL_MODEL_MANIFEST, reconcileAiModelCatalog } from "../src/ai/model-catalog";
import { aiModelsDb } from "../src/db/ai-models";

describe("catálogo curado OpenAI", () => {
  it("contém somente IDs OpenAI exatos", () => {
    expect(AI_EXTERNAL_MODEL_MANIFEST.length).toBeGreaterThan(0);
    expect(AI_EXTERNAL_MODEL_MANIFEST.every((model) =>
      model.provider === "openai" && model.modelId.startsWith("openai/"))).toBe(true);
    expect(AI_EXTERNAL_MODEL_MANIFEST.map((model) => model.modelId)).toEqual([
      "openai/gpt-5.6-sol",
      "openai/gpt-5.6-terra",
      "openai/gpt-5.6-luna",
    ]);
  });

  it("reconcilia sem descoberta remota e não rebaixa modelo homologado", async () => {
    const result = await reconcileAiModelCatalog(env, {
      observedAt: "2026-08-25T12:00:00.000Z",
    });
    expect(result).toEqual({
      manifestCandidates: AI_EXTERNAL_MODEL_MANIFEST.length,
      workersAiObserved: 0,
      lifecycleChanges: 0,
      unavailable: 0,
      remote: "skipped",
    });
    const all = await aiModelsDb(env.DB).list(true);
    const manifestIds = new Set(AI_EXTERNAL_MODEL_MANIFEST.map((model) => model.modelId));
    expect(all.filter((model) => manifestIds.has(model.modelId)))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ provider: "openai", status: "available" }),
      ]));
  });
});
