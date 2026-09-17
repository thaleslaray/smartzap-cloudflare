import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { SMARTZAP_AI_CONTRACT_VERSION } from "../src/ai/contract";
import {
  AI_CAPABILITY_HOMOLOGATION,
  AI_RELEASE_HOMOLOGATION,
  capabilityHomologationFingerprints,
} from "../src/ai/release-contract";
import { aiModelsDb } from "../src/db/ai-models";

const releaseFingerprints = {
  contractFingerprint: AI_RELEASE_HOMOLOGATION.fingerprints.contract,
  corpusFingerprint: AI_RELEASE_HOMOLOGATION.fingerprints.corpus,
  promptFingerprint: AI_RELEASE_HOMOLOGATION.fingerprints.prompt,
};

function capabilityFingerprints(capability: "JSON_STRICT" | "TOOLS" | "REASONING" | "STREAMING") {
  const fingerprints = capabilityHomologationFingerprints(capability);
  return {
    contractFingerprint: fingerprints.contract,
    corpusFingerprint: fingerprints.corpus,
    promptFingerprint: fingerprints.prompt,
  };
}

describe("catálogo positivo de modelos", () => {
  it("expõe somente o modelo homologado e mantém candidatos ocultos", async () => {
    const candidateId = `openai/list-hidden-${crypto.randomUUID()}`;
    await aiModelsDb(env.DB).upsertCandidate({
      provider: "openai",
      modelId: candidateId,
      displayName: "Candidato oculto",
      capabilities: ["TEXT_BASIC", "GROUNDING"],
    });
    const models = await aiModelsDb(env.DB).list();
    expect(models.map((model) => model.key)).toContain(
      "openai:openai/gpt-5.6-sol",
    );
    expect(models.some((model) => model.status === "candidate")).toBe(false);
    expect((await aiModelsDb(env.DB).list(true)).some(
      (model) => model.status === "candidate",
    )).toBe(true);
  });

  it("não permite selecionar candidato ou o mesmo modelo como fallback", async () => {
    const models = aiModelsDb(env.DB);
    const candidateId = `openai/candidate-${crypto.randomUUID()}`;
    const candidateKey = `openai:${candidateId}`;
    await models.upsertCandidate({
      provider: "openai",
      modelId: candidateId,
      displayName: "Candidato não homologado",
      capabilities: ["TEXT_BASIC", "GROUNDING"],
    });
    expect(await models.setSelection(
      candidateKey,
      null,
    )).toBe(false);
    expect(await models.setSelection(
      "openai:openai/gpt-5.6-sol",
      "openai:openai/gpt-5.6-sol",
    )).toBe(false);
    expect((await models.selection()).primary.key).toBe(
      "openai:openai/gpt-5.6-sol",
    );
  });

  it("usa esforço leve como padrão da seleção global", async () => {
    expect((await aiModelsDb(env.DB).selection()).reasoningEffort).toBe("low");
  });

  it("rejeita modelo com evidência de uma versão anterior", async () => {
    const models = aiModelsDb(env.DB);
    const referenceKey = "openai:openai/gpt-5.6-sol";
    await env.DB.prepare(
      "UPDATE ai_model_catalog SET prompt_fingerprint=?2 WHERE model_key=?1",
    ).bind(referenceKey, "f".repeat(64)).run();
    await expect(models.selection()).rejects.toThrow(
      "modelo principal de IA indisponível",
    );
    await env.DB.prepare(
      "UPDATE ai_model_catalog SET prompt_fingerprint=?2 WHERE model_key=?1",
    ).bind(referenceKey, releaseFingerprints.promptFingerprint).run();
    await expect(models.selection()).resolves.toMatchObject({
      primary: { key: referenceKey },
    });
  });

  it("modelo novo permanece candidato até homologação integral", async () => {
    const models = aiModelsDb(env.DB);
    const modelId = `openai/model-${crypto.randomUUID()}`;
    const modelKey = `openai:${modelId}`;
    await models.upsertCandidate({
      provider: "openai",
      modelId,
      displayName: "Modelo novo",
      capabilities: ["TEXT_BASIC"],
    });
    expect((await models.get(modelKey))?.status).toBe("candidate");
    expect((await models.list()).some((model) => model.key === modelKey)).toBe(false);

    await models.recordHomologation(
      crypto.randomUUID(),
      {
        contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
        modelKey,
        capabilities: ["TEXT_BASIC", "GROUNDING"],
        status: "passed",
        scenarios: 28,
        attemptsPerScenario: 3,
        passedRuns: 84,
        failedRuns: 0,
        ...releaseFingerprints,
        completedAt: "2026-08-15T12:00:00.000Z",
      },
    );
    expect((await models.get(modelKey))?.status).toBe("available");
    expect((await models.list()).some((model) => model.key === modelKey)).toBe(true);
  });

  it("rejeita uma homologação parcial mesmo que ela declare sucesso", async () => {
    const models = aiModelsDb(env.DB);
    const modelId = `google/model-${crypto.randomUUID()}`;
    const modelKey = `google:${modelId}`;
    await models.upsertCandidate({
      provider: "google",
      modelId,
      displayName: "Modelo parcial",
      capabilities: ["TEXT_BASIC"],
    });

    await expect(models.recordHomologation(
      crypto.randomUUID(),
      {
        contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
        modelKey,
        capabilities: ["TEXT_BASIC"],
        status: "passed",
        scenarios: 1,
        attemptsPerScenario: 1,
        passedRuns: 1,
        failedRuns: 0,
        ...releaseFingerprints,
        completedAt: "2026-08-15T12:00:00.000Z",
      },
    )).rejects.toThrow("matriz oficial desta release");
    expect((await models.get(modelKey))?.status).toBe("candidate");
  });

  it("não permite seleção global de modelo sem grounding homologado", async () => {
    const models = aiModelsDb(env.DB);
    const modelId = `openai/text-only-${crypto.randomUUID()}`;
    const modelKey = `openai:${modelId}`;
    await models.upsertCandidate({
      provider: "openai",
      modelId,
      displayName: "Somente conversa",
      capabilities: ["TEXT_BASIC"],
    });
    await models.recordHomologation(
      crypto.randomUUID(),
      {
        contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
        modelKey,
        capabilities: ["TEXT_BASIC"],
        status: "passed",
        scenarios: 28,
        attemptsPerScenario: 3,
        passedRuns: 84,
        failedRuns: 0,
        ...releaseFingerprints,
        completedAt: "2026-08-15T12:00:00.000Z",
      },
    );

    expect((await models.get(modelKey))?.status).toBe("available");
    await expect(models.setSelection(modelKey, null)).resolves.toBe(false);
  });

  it("rejeita fingerprints inventados e capacidades sem corpus aprovado", async () => {
    const models = aiModelsDb(env.DB);
    const modelId = `anthropic/model-${crypto.randomUUID()}`;
    const modelKey = `anthropic:${modelId}`;
    await models.upsertCandidate({
      provider: "anthropic",
      modelId,
      displayName: "Modelo com evidência inválida",
      capabilities: ["TEXT_BASIC"],
    });
    const base = {
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      modelKey,
      status: "passed" as const,
      scenarios: 28,
      attemptsPerScenario: 3,
      passedRuns: 84,
      failedRuns: 0,
      ...releaseFingerprints,
      completedAt: "2026-08-15T12:00:00.000Z",
    };

    await expect(models.recordHomologation(crypto.randomUUID(), {
      ...base,
      capabilities: ["TEXT_BASIC"],
      contractFingerprint: "f".repeat(64),
    })).rejects.toThrow("fingerprints");
    await expect(models.recordHomologation(crypto.randomUUID(), {
      ...base,
      capabilities: ["JSON_STRICT"],
    })).rejects.toThrow("capacidade sem matriz");
    expect((await models.get(modelKey))?.status).toBe("candidate");
  });

  it("registra capacidades separadamente sem reprovar o contrato base", async () => {
    const models = aiModelsDb(env.DB);
    const modelKey = "openai:openai/gpt-5.6-sol";
    const before = await models.get(modelKey);
    expect(before?.status).toBe("available");

    const reportBase = {
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      modelKey,
      scenarios: AI_CAPABILITY_HOMOLOGATION.scenarios,
      attemptsPerScenario: AI_CAPABILITY_HOMOLOGATION.attemptsPerScenario,
      evidenceFingerprint: "b".repeat(64),
      completedAt: "2026-08-16T20:00:00.000Z",
    };
    await models.recordCapabilityHomologation(crypto.randomUUID(), {
      ...reportBase,
      capability: "JSON_STRICT",
      ...capabilityFingerprints("JSON_STRICT"),
      status: "passed",
      passedRuns: 18,
      failedRuns: 0,
    });
    await models.recordCapabilityHomologation(crypto.randomUUID(), {
      ...reportBase,
      capability: "STREAMING",
      ...capabilityFingerprints("STREAMING"),
      status: "failed",
      passedRuns: 17,
      failedRuns: 1,
      completedAt: "2026-08-16T20:01:00.000Z",
    });

    const after = await models.get(modelKey);
    expect(after?.status).toBe("available");
    expect(after?.capabilities).toContain("JSON_STRICT");
    expect(after?.capabilities).not.toContain("STREAMING");
    expect(await models.listCapabilityHomologations(modelKey)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ capability: "JSON_STRICT", status: "passed" }),
        expect.objectContaining({ capability: "STREAMING", status: "failed" }),
      ]),
    );
  });

  it("preserva capacidades avançadas aprovadas ao regravar a matriz base", async () => {
    const models = aiModelsDb(env.DB);
    const modelId = `openai/base-after-capability-${crypto.randomUUID()}`;
    const modelKey = `openai:${modelId}`;
    await models.upsertCandidate({
      provider: "openai",
      modelId,
      displayName: "Base posterior à capacidade",
      capabilities: ["TEXT_BASIC", "GROUNDING"],
    });
    const baseReport = {
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      modelKey,
      capabilities: ["TEXT_BASIC", "GROUNDING"] as ("TEXT_BASIC" | "GROUNDING")[],
      status: "passed" as const,
      scenarios: AI_RELEASE_HOMOLOGATION.scenarios,
      attemptsPerScenario: AI_RELEASE_HOMOLOGATION.attemptsPerScenario,
      passedRuns: 84,
      failedRuns: 0,
      ...releaseFingerprints,
      completedAt: "2026-08-17T04:00:00.000Z",
    };
    await models.recordHomologation(crypto.randomUUID(), baseReport);
    await models.recordCapabilityHomologation(crypto.randomUUID(), {
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      modelKey,
      capability: "JSON_STRICT",
      status: "passed",
      scenarios: AI_CAPABILITY_HOMOLOGATION.scenarios,
      attemptsPerScenario: AI_CAPABILITY_HOMOLOGATION.attemptsPerScenario,
      passedRuns: 18,
      failedRuns: 0,
      ...capabilityFingerprints("JSON_STRICT"),
      evidenceFingerprint: "d".repeat(64),
      completedAt: "2026-08-17T04:01:00.000Z",
    });

    await env.DB.prepare(
      "UPDATE ai_model_catalog SET capabilities_json=?2 WHERE model_key=?1",
    ).bind(modelKey, JSON.stringify(["TEXT_BASIC", "GROUNDING"])).run();
    await models.recordHomologation(crypto.randomUUID(), {
      ...baseReport,
      completedAt: "2026-08-17T04:02:00.000Z",
    });

    expect((await models.get(modelKey))?.capabilities).toEqual([
      "TEXT_BASIC",
      "GROUNDING",
      "JSON_STRICT",
    ]);
  });
});

describe("API de seleção de modelos", () => {
  const headers = { "x-api-key": "dev-api-key", "content-type": "application/json" };
  const homologationHeaders = {
    "x-qa-mutation-key": "dev-mutation-key",
    "content-type": "application/json",
  };

  it("não expõe candidatos e recusa seleção não homologada", async () => {
    const candidateId = `openai/api-candidate-${crypto.randomUUID()}`;
    const candidateKey = `openai:${candidateId}`;
    await aiModelsDb(env.DB).upsertCandidate({
      provider: "openai",
      modelId: candidateId,
      displayName: "Candidato oculto da API",
      capabilities: ["TEXT_BASIC", "GROUNDING"],
    });
    const response = await SELF.fetch("https://x.com/api/settings/ai-models", { headers });
    expect(response.status).toBe(200);
    const payload = await response.json() as {
      models: Array<{ key: string; status: string }>;
      selection: { primaryModelKey: string; fallbackModelKey: string | null };
    };
    expect(payload.models.every((item) => item.status === "available")).toBe(true);
    expect(payload.models.some((item) => item.key === "openai:openai/gpt-5.6-sol")).toBe(true);
    expect(payload.models.some((item) => item.key === candidateKey)).toBe(false);
    expect(payload.selection.primaryModelKey).toBe("openai:openai/gpt-5.6-sol");

    const rejected = await SELF.fetch("https://x.com/api/settings/ai-models/selection", {
      method: "PUT",
      headers,
      body: JSON.stringify({
        primaryModelKey: candidateKey,
        fallbackModelKey: null,
      }),
    });
    expect(rejected.status).toBe(409);

    const probeRejected = await SELF.fetch("https://x.com/api/settings/ai-models/test", {
      method: "POST",
      headers,
      body: JSON.stringify({ modelKey: candidateKey }),
    });
    expect(probeRejected.status).toBe(409);
    expect(await probeRejected.json()).toEqual({
      error: "somente modelos homologados podem ser testados",
    });
  });

  it("oculta o catálogo de homologação de API key e sessão comuns", async () => {
    const candidateId = `openai/hidden-${crypto.randomUUID()}`;
    const candidateKey = `openai:${candidateId}`;
    await aiModelsDb(env.DB).upsertCandidate({
      provider: "openai",
      modelId: candidateId,
      displayName: "Candidato protegido",
      capabilities: ["TEXT_BASIC", "GROUNDING"],
    });
    const hidden = await SELF.fetch(
      "https://x.com/api/settings/ai-models/homologation",
      { headers },
    );
    expect(hidden.status).toBe(404);

    const visible = await SELF.fetch(
      "https://x.com/api/settings/ai-models/homologation",
      { headers: homologationHeaders },
    );
    expect(visible.status).toBe(200);
    const payload = await visible.json() as {
      models: Array<{ key: string; status: string }>;
    };
    expect(payload.models).toEqual(expect.arrayContaining([
      expect.objectContaining({
        key: candidateKey,
        status: "candidate",
      }),
    ]));
  });

  it("não promove por relatório parcial e promove somente a matriz oficial", async () => {
    const models = aiModelsDb(env.DB);
    const modelId = `openai/api-route-${crypto.randomUUID()}`;
    const modelKey = `openai:${modelId}`;
    await models.upsertCandidate({
      provider: "openai",
      modelId,
      displayName: "Candidato da rota protegida",
      capabilities: ["TEXT_BASIC", "GROUNDING"],
    });
    const base = {
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      modelKey,
      capabilities: ["TEXT_BASIC", "GROUNDING"],
      status: "passed",
      ...releaseFingerprints,
      completedAt: "2026-08-15T12:00:00.000Z",
    };

    const partial = await SELF.fetch(
      "https://x.com/api/settings/ai-models/homologation",
      {
        method: "POST",
        headers: homologationHeaders,
        body: JSON.stringify({
          report: {
            ...base,
            scenarios: 1,
            attemptsPerScenario: 1,
            passedRuns: 1,
            failedRuns: 0,
          },
        }),
      },
    );
    expect(partial.status).toBe(409);
    expect((await models.get(modelKey))?.status).toBe("candidate");

    const complete = await SELF.fetch(
      "https://x.com/api/settings/ai-models/homologation",
      {
        method: "POST",
        headers: homologationHeaders,
        body: JSON.stringify({
          report: {
            ...base,
            scenarios: 28,
            attemptsPerScenario: 3,
            passedRuns: 84,
            failedRuns: 0,
          },
        }),
      },
    );
    expect(complete.status).toBe(201);
    expect((await models.get(modelKey))?.status).toBe("available");
  });

  it("registra a matriz integral reprovada sem expor o candidato para seleção", async () => {
    const models = aiModelsDb(env.DB);
    const modelId = `workers-ai/rejected-${crypto.randomUUID()}`;
    const modelKey = `workers_ai:${modelId}`;
    await models.upsertCandidate({
      provider: "workers_ai",
      modelId,
      displayName: "Referência reprovada",
      capabilities: ["TEXT_BASIC", "GROUNDING"],
    });

    const response = await SELF.fetch(
      "https://x.com/api/settings/ai-models/homologation",
      {
        method: "POST",
        headers: homologationHeaders,
        body: JSON.stringify({
          report: {
            contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
            modelKey,
            capabilities: ["TEXT_BASIC", "GROUNDING"],
            status: "failed",
            scenarios: 28,
            attemptsPerScenario: 3,
            passedRuns: 81,
            failedRuns: 3,
            ...releaseFingerprints,
            completedAt: "2026-08-16T12:00:00.000Z",
          },
        }),
      },
    );

    expect(response.status).toBe(201);
    expect((await models.get(modelKey))?.status).toBe("rejected");
    expect((await models.get(modelKey))?.rejectionReason).toContain("3 de 84");
    const publicCatalog = await SELF.fetch("https://x.com/api/settings/ai-models", { headers });
    const payload = await publicCatalog.json() as { models: Array<{ key: string }> };
    expect(payload.models.some((model) => model.key === modelKey)).toBe(false);
  });

  it("protege e registra capacidades avançadas sem promover combinações falhas", async () => {
    const models = aiModelsDb(env.DB);
    const modelId = `google/capability-route-${crypto.randomUUID()}`;
    const modelKey = `google:${modelId}`;
    await models.upsertCandidate({
      provider: "google",
      modelId,
      displayName: "Candidato de capacidade da rota",
      capabilities: ["TEXT_BASIC", "GROUNDING"],
    });

    const hiddenRun = await SELF.fetch(
      "https://x.com/api/settings/ai-models/capability-run",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ request: {} }),
      },
    );
    expect(hiddenRun.status).toBe(404);

    const base = {
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      modelKey,
      scenarios: AI_CAPABILITY_HOMOLOGATION.scenarios,
      attemptsPerScenario: AI_CAPABILITY_HOMOLOGATION.attemptsPerScenario,
      evidenceFingerprint: "c".repeat(64),
      completedAt: "2026-08-16T21:00:00.000Z",
    };
    const passed = await SELF.fetch(
      "https://x.com/api/settings/ai-models/capability-homologation",
      {
        method: "POST",
        headers: homologationHeaders,
        body: JSON.stringify({
          report: {
            ...base,
            capability: "JSON_STRICT",
            ...capabilityFingerprints("JSON_STRICT"),
            status: "passed",
            passedRuns: 18,
            failedRuns: 0,
          },
        }),
      },
    );
    expect(passed.status).toBe(201);
    expect((await models.get(modelKey))?.capabilities).toContain("JSON_STRICT");

    const failed = await SELF.fetch(
      "https://x.com/api/settings/ai-models/capability-homologation",
      {
        method: "POST",
        headers: homologationHeaders,
        body: JSON.stringify({
          report: {
            ...base,
            capability: "TOOLS",
            ...capabilityFingerprints("TOOLS"),
            status: "failed",
            passedRuns: 17,
            failedRuns: 1,
            completedAt: "2026-08-16T21:01:00.000Z",
          },
        }),
      },
    );
    expect(failed.status).toBe(201);
    expect((await models.get(modelKey))?.capabilities).not.toContain("TOOLS");

    const forged = await SELF.fetch(
      "https://x.com/api/settings/ai-models/capability-homologation",
      {
        method: "POST",
        headers: homologationHeaders,
        body: JSON.stringify({
          report: {
            ...base,
            capability: "STREAMING",
            ...capabilityFingerprints("STREAMING"),
            status: "passed",
            passedRuns: 18,
            failedRuns: 0,
            promptFingerprint: "f".repeat(64),
          },
        }),
      },
    );
    expect(forged.status).toBe(409);
    expect((await models.get(modelKey))?.capabilities).not.toContain("STREAMING");
  });
});
