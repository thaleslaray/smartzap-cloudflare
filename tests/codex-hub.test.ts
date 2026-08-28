import { describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import {
  SMARTZAP_AI_CONTRACT_VERSION,
  type AiModelDescriptor,
  type SmartZapAiAdapter,
  type SmartZapAiRequest,
  type SmartZapAiResult,
} from "../src/ai/contract";
import {
  CodexHubAdapter,
  PrimaryWithFallbackAdapter,
  codexHubConfigured,
  disconnectCodexHub,
} from "../src/ai/adapters/codex-hub";
import {
  homologationCapabilityExecution,
  probeAvailableAiModel,
  probeGroundedAiModel,
  selectedAiExecution,
} from "../src/ai/selected-binding";

const model: AiModelDescriptor = {
  key: "openai:openai/gpt-5.6-sol",
  provider: "openai",
  modelId: "openai/gpt-5.6-sol",
  displayName: "GPT-5.6 Sol — OpenAI",
  status: "available",
  capabilities: ["TEXT_BASIC", "GROUNDING"],
  contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
  lastHomologatedAt: "2026-08-27T12:00:00.000Z",
  contractFingerprint: "a".repeat(64),
  corpusFingerprint: "b".repeat(64),
  promptFingerprint: "c".repeat(64),
  rejectionReason: null,
  catalogSource: "release_manifest",
  costTier: "high",
  inputPricePerMillionUsd: null,
  outputPricePerMillionUsd: null,
  lifecycleCheckedAt: null,
  plannedDeprecationAt: null,
  lastSeenAt: null,
};

function request(): SmartZapAiRequest {
  return {
    contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
    requestId: crypto.randomUUID(),
    idempotencyKey: `draft:${crypto.randomUUID()}`,
    profile: "conversation",
    modelKey: model.key,
    messages: [
      { role: "system", content: "Responda em português." },
      { role: "user", content: "Escreva uma saudação." },
    ],
    responseFormat: { type: "text" },
    maxOutputTokens: 128,
    deadlineMs: 20_000,
  };
}

function structuredRequest(): SmartZapAiRequest {
  return {
    ...request(),
    profile: "structured",
    responseFormat: {
      type: "json",
      schemaName: "classificacao_atendimento",
      strict: true,
      schema: {
        type: "object",
        properties: {
          intent: { type: "string", enum: ["support", "sales"] },
        },
        required: ["intent"],
        additionalProperties: false,
      },
    },
  };
}

function hubEnv(handler: (request: Request) => Promise<Response>) {
  const fetch = vi.fn(handler);
  const environment = {
    EA_CODEX_HUB: { fetch },
    EA_CODEX_CONSUMER_ID: `consumer_${"a".repeat(32)}`,
    EA_CODEX_CONSUMER_TOKEN: "t".repeat(43),
    EA_CODEX_INSTALLATION_ID: "smartzap-installation",
    EA_CODEX_WORKER_NAME: "smartzap-installation",
  } as unknown as Env;
  return { environment, fetch };
}

describe("SmartZap como consumidor do EA Codex Hub", () => {
  it("envia somente pelo Service Binding e usa o payload versionado", async () => {
    const { environment, fetch } = hubEnv(async () => Response.json({
      ok: true,
      data: {
        text: "Olá!",
        model: "gpt-5.6-sol",
        reasoningEffort: "low",
        usage: { input_tokens: 8, output_tokens: 2 },
      },
    }));
    expect(codexHubConfigured(environment)).toBe(true);
    const result = await new CodexHubAdapter(environment, model, "low")
      .generate(request(), new AbortController().signal);
    expect(result).toMatchObject({
      status: "success",
      output: { type: "text", text: "Olá!" },
      usage: { inputTokens: 8, outputTokens: 2 },
    });
    const sent = fetch.mock.calls[0]![0] as Request;
    expect(sent.url).toBe("https://ea-codex-hub.internal/v1/generate");
    expect(sent.headers.get("authorization")).toBe(`Bearer ${"t".repeat(43)}`);
    expect(sent.headers.get("x-ea-consumer-id")).toBe(`consumer_${"a".repeat(32)}`);
    await expect(sent.json()).resolves.toMatchObject({
      schemaVersion: 1,
      capability: "compose",
      model: "gpt-5.6-sol",
      reasoningEffort: "low",
      payload: { system: "Responda em português.", user: "USER: Escreva uma saudação." },
    });
  });

  it("mapeia JSON_STRICT para classify e valida a resposta contra o schema", async () => {
    const structuredModel: AiModelDescriptor = {
      ...model,
      capabilities: ["TEXT_BASIC", "GROUNDING", "JSON_STRICT"],
    };
    const { environment, fetch } = hubEnv(async () => Response.json({
      ok: true,
      data: {
        text: JSON.stringify({ intent: "support" }),
        model: "gpt-5.6-sol",
        reasoningEffort: "low",
      },
    }));

    const result = await new CodexHubAdapter(environment, structuredModel, "low")
      .generate(structuredRequest(), new AbortController().signal);

    expect(result).toMatchObject({
      status: "success",
      output: { type: "json", value: { intent: "support" } },
    });
    const sent = fetch.mock.calls[0]![0] as Request;
    const body = await sent.json() as Record<string, unknown>;
    expect(body.capability).toBe("classify");
    expect(body.payload).toMatchObject({
      system: expect.stringContaining("somente com um objeto JSON válido"),
      user: expect.stringContaining("JSON_SCHEMA (classificacao_atendimento)"),
    });
  });

  it("recusa resultado classify fora do schema e não o expõe como texto", async () => {
    const structuredModel: AiModelDescriptor = {
      ...model,
      capabilities: ["TEXT_BASIC", "GROUNDING", "JSON_STRICT"],
    };
    const { environment } = hubEnv(async () => Response.json({
      ok: true,
      data: {
        text: JSON.stringify({ intent: "other" }),
        model: "gpt-5.6-sol",
        reasoningEffort: "low",
      },
    }));

    const result = await new CodexHubAdapter(environment, structuredModel, "low")
      .generate(structuredRequest(), new AbortController().signal);

    expect(result).toMatchObject({
      status: "error",
      error: { code: "invalid_response", ambiguous: false },
    });
  });

  it("não anuncia classify sem homologação JSON_STRICT do modelo", async () => {
    const { environment, fetch } = hubEnv(async () => Response.json({ ok: true, data: {} }));
    const result = await new CodexHubAdapter(environment, model, "low")
      .generate(structuredRequest(), new AbortController().signal);

    expect(result).toMatchObject({
      status: "error",
      error: { code: "unsupported_capability", retryable: false, ambiguous: false },
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("leva uma operação estruturada real do SmartZap ao classify do Hub", async () => {
    const fetch = vi.fn(async (_request: Request) => Response.json({
      ok: true,
      data: {
        text: JSON.stringify({ intent: "support" }),
        model: "gpt-5.6-sol",
        reasoningEffort: "low",
        usage: { input_tokens: 8, output_tokens: 2 },
      },
    }));
    await env.DB.prepare(
      `UPDATE ai_model_catalog
       SET capabilities_json='["TEXT_BASIC","GROUNDING","JSON_STRICT"]'
       WHERE model_key='openai:openai/gpt-5.6-sol'`,
    ).run();
    await env.DB.prepare(
      "UPDATE ai_model_selection SET execution_backend='codex_hub' WHERE scope='global'",
    ).run();
    try {
      const runtimeEnv = {
        ...env,
        AI_ENABLED: "true",
        EA_CODEX_HUB: { fetch },
        EA_CODEX_CONSUMER_ID: `consumer_${"a".repeat(32)}`,
        EA_CODEX_CONSUMER_TOKEN: "t".repeat(43),
        EA_CODEX_INSTALLATION_ID: "smartzap-installation",
        EA_CODEX_WORKER_NAME: "smartzap-installation",
      } as unknown as Env;
      const { ai } = await selectedAiExecution(runtimeEnv);
      const response = await ai.run("ignored", {
        messages: [
          { role: "system", content: "Classifique o atendimento." },
          { role: "user", content: "Preciso de ajuda com meu acesso." },
        ],
        max_tokens: 64,
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "classificacao_atendimento",
            strict: true,
            schema: {
              type: "object",
              properties: { intent: { type: "string", enum: ["support", "sales"] } },
              required: ["intent"],
              additionalProperties: false,
            },
          },
        },
      }, { gateway: { metadata: { feature: "intent-classifier" } } });

      expect(response).toMatchObject({ response: { intent: "support" } });
      const sent = fetch.mock.calls[0]![0] as Request;
      await expect(sent.clone().json()).resolves.toMatchObject({ capability: "classify" });

      await expect(homologationCapabilityExecution(
        runtimeEnv,
        model.key,
        structuredRequest(),
      )).resolves.toMatchObject({
        status: "success",
        output: { type: "json", value: { intent: "support" } },
      });
      await expect(probeAvailableAiModel(runtimeEnv, model.key)).resolves.toMatchObject({
        status: "success",
      });
      await expect(probeGroundedAiModel(runtimeEnv, model.key, ["Fonte autorizada."]))
        .resolves.toMatchObject({ status: "success" });
      const capabilities = await Promise.all(fetch.mock.calls.map(async ([request]) => (
        await (request as Request).clone().json() as { capability: string }
      ).capability));
      expect(capabilities).toEqual(["classify", "classify", "compose", "compose"]);
    } finally {
      await env.DB.prepare(
        `UPDATE ai_model_catalog
         SET capabilities_json='["TEXT_BASIC","GROUNDING"]'
         WHERE model_key='openai:openai/gpt-5.6-sol'`,
      ).run();
      await env.DB.prepare(
        "UPDATE ai_model_selection SET execution_backend='openai_byok' WHERE scope='global'",
      ).run();
    }
  });

  it("preserva o provider atual como fallback quando o Hub falha", async () => {
    const { environment } = hubEnv(async () => Response.json({
      ok: false,
      error: { code: "auth_expired", message: "Reconecte" },
    }, { status: 401 }));
    const fallbackResult: SmartZapAiResult = {
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      requestId: request().requestId,
      status: "success",
      provider: "openai",
      modelId: model.modelId,
      output: { type: "text", text: "Resposta via API" },
      finishReason: "stop",
      usage: { inputTokens: 1, outputTokens: 2 },
      durationMs: 1,
    };
    const fallback: SmartZapAiAdapter = {
      provider: "openai",
      capabilities: new Set(["TEXT_BASIC", "GROUNDING"]),
      generate: vi.fn(async (value) => ({ ...fallbackResult, requestId: value.requestId })),
    };
    const value = request();
    const result = await new PrimaryWithFallbackAdapter(
      new CodexHubAdapter(environment, model, "low"),
      fallback,
    ).generate(value, new AbortController().signal);
    expect(result).toMatchObject({ status: "success", output: { text: "Resposta via API" } });
    expect(fallback.generate).toHaveBeenCalledOnce();
  });

  it("não repete pela API quando o resultado do Hub é ambíguo", async () => {
    const ambiguousFailure = (value: SmartZapAiRequest): SmartZapAiResult => ({
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      requestId: value.requestId,
      status: "error",
      provider: "openai",
      modelId: model.modelId,
      error: { code: "timeout", retryable: true, ambiguous: true },
      durationMs: 20_000,
    });
    const primary: SmartZapAiAdapter = {
      provider: "openai",
      capabilities: new Set(["TEXT_BASIC", "GROUNDING"]),
      generate: vi.fn(async (value) => ambiguousFailure(value)),
    };
    const fallback: SmartZapAiAdapter = {
      provider: "openai",
      capabilities: new Set(["TEXT_BASIC", "GROUNDING"]),
      generate: vi.fn(),
    };
    const result = await new PrimaryWithFallbackAdapter(primary, fallback)
      .generate(request(), new AbortController().signal);
    expect(result).toMatchObject({ status: "error", error: { code: "timeout", ambiguous: true } });
    expect(fallback.generate).not.toHaveBeenCalled();
  });

  it("exige confirmação explícita no pedido de logout global", async () => {
    const { environment, fetch } = hubEnv(async () => Response.json({
      ok: true,
      data: { disconnected: true },
    }));

    await expect(disconnectCodexHub(environment)).resolves.toEqual({ disconnected: true });
    const sent = fetch.mock.calls[0]![0] as Request;
    expect(sent.method).toBe("DELETE");
    expect(sent.url).toBe("https://ea-codex-hub.internal/v1/auth");
    expect(sent.headers.get("x-ea-confirm-global-logout")).toBe("true");
  });
});
