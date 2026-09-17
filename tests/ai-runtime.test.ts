import { describe, expect, it, vi } from "vitest";
import {
  SMARTZAP_AI_CONTRACT_VERSION,
  type AiModelDescriptor,
  type SmartZapAiAdapter,
  type SmartZapAiRequest,
  type SmartZapAiResult,
} from "../src/ai/contract";
import { CloudflareGatewayAdapter } from "../src/ai/adapters/cloudflare-gateway";
import {
  CloudflareAiBindingAdapter,
  cloudflareProviderPayload,
} from "../src/ai/adapters/cloudflare-ai-binding";
import { executeAiRuntime } from "../src/ai/runtime";
import {
  adapterFor,
  aiIdempotencyKey,
  homologationAttemptFromThrownError,
} from "../src/ai/selected-binding";

const fingerprint = "a".repeat(64);
function model(
  provider: AiModelDescriptor["provider"],
  modelId: string,
  capabilities: AiModelDescriptor["capabilities"] = ["TEXT_BASIC"],
): AiModelDescriptor {
  return {
    key: `${provider}:${modelId}`,
    provider,
    modelId,
    displayName: modelId,
    status: "available",
    capabilities,
    contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
    lastHomologatedAt: "2026-08-15T12:00:00.000Z",
    contractFingerprint: fingerprint,
    corpusFingerprint: fingerprint,
    promptFingerprint: fingerprint,
    rejectionReason: null,
    catalogSource: "release_manifest",
    costTier: "unknown",
    inputPricePerMillionUsd: null,
    outputPricePerMillionUsd: null,
    lifecycleCheckedAt: null,
    plannedDeprecationAt: null,
    lastSeenAt: null,
  };
}

function request(primary: AiModelDescriptor): SmartZapAiRequest {
  return {
    contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
    requestId: crypto.randomUUID(),
    idempotencyKey: `draft:${crypto.randomUUID()}`,
    profile: "conversation",
    modelKey: primary.key,
    messages: [{ role: "user", content: "Olá" }],
    responseFormat: { type: "text" },
    maxOutputTokens: 100,
    deadlineMs: 5_000,
  };
}

function capabilityRequest(
  descriptor: AiModelDescriptor,
  profile: SmartZapAiRequest["profile"],
): SmartZapAiRequest {
  const base = {
    contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
    requestId: crypto.randomUUID(),
    idempotencyKey: `capability:${crypto.randomUUID()}`,
    profile,
    modelKey: descriptor.key,
    messages: [{ role: "user" as const, content: "Execute o teste." }],
    maxOutputTokens: 256,
    deadlineMs: 5_000,
  };
  if (profile === "structured") return {
    ...base,
    profile,
    responseFormat: {
      type: "json",
      schemaName: "test_result",
      strict: true,
      schema: {
        type: "object",
        properties: { status: { type: "string", enum: ["aprovado"] } },
        required: ["status"],
        additionalProperties: false,
      },
    },
  };
  if (profile === "tools") return {
    ...base,
    profile,
    responseFormat: { type: "text" },
    tools: [{
      name: "lookup_contact",
      description: "Consulta um contato",
      inputSchema: {
        type: "object",
        properties: { phone: { type: "string" } },
        required: ["phone"],
        additionalProperties: false,
      },
      idempotent: true,
    }],
  };
  if (profile === "reasoning") return {
    ...base,
    profile,
    responseFormat: { type: "text" },
    reasoning: { effort: "medium", exposeSummary: false },
  };
  return { ...base, profile, responseFormat: { type: "text" } };
}

function adapter(
  descriptor: AiModelDescriptor,
  result: SmartZapAiResult,
  generate: SmartZapAiAdapter["generate"] = async () => result,
): SmartZapAiAdapter {
  return {
    provider: descriptor.provider,
    capabilities: new Set(descriptor.capabilities),
    generate,
  };
}

describe("runtime de IA", () => {
  it("registra erro lançado antes da resposta do adapter na evidência de homologação", () => {
    const descriptor = model("workers_ai", "@cf/openai/gpt-oss-20b");
    const providerFailure = homologationAttemptFromThrownError(
      descriptor,
      Date.now() - 25,
      new Error("upstream indisponível"),
    );
    const timeout = homologationAttemptFromThrownError(
      descriptor,
      Date.now() - 25,
      Object.assign(new Error("abortado"), { name: "AbortError" }),
    );

    expect(providerFailure).toMatchObject({
      status: "error",
      provider: "workers_ai",
      modelId: "@cf/openai/gpt-oss-20b",
      errorCode: "provider_error",
      providerStatus: null,
      providerCode: "error",
      inputTokens: null,
      outputTokens: null,
      validationError: null,
    });
    expect(providerFailure.durationMs).toBeGreaterThanOrEqual(0);
    expect(timeout.errorCode).toBe("timeout");
    expect(timeout.providerCode).toBe("aborterror");
  });

  it("mantém chave idempotente estável para a mesma operação", async () => {
    const messages = [{ role: "user" as const, content: "Olá" }];
    const first = await aiIdempotencyKey("human-reviewed-draft", messages);
    const second = await aiIdempotencyKey("human-reviewed-draft", messages);
    expect(first).toBe(second);
    expect(first).toMatch(/^human-reviewed-draft:[a-f0-9]{64}$/);
    await expect(aiIdempotencyKey("grounded-automation", messages)).resolves.not.toBe(first);
  });

  it("usa fallback uma única vez em falha retryable e não ambígua", async () => {
    const primary = model("workers_ai", "@cf/openai/gpt-oss-20b");
    const fallback = model("openai", "openai/gpt-5.6-sol");
    const req = request(primary);
    const primaryGenerate = vi.fn(async (
      _request: SmartZapAiRequest,
      _signal: AbortSignal,
    ): Promise<SmartZapAiResult> => ({
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      requestId: req.requestId,
      status: "error",
      provider: primary.provider,
      modelId: primary.modelId,
      error: { code: "rate_limit", retryable: true, ambiguous: false },
      durationMs: 10,
    }));
    const fallbackGenerate = vi.fn(async (
      _request: SmartZapAiRequest,
      _signal: AbortSignal,
    ): Promise<SmartZapAiResult> => ({
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      requestId: req.requestId,
      status: "success",
      provider: fallback.provider,
      modelId: fallback.modelId,
      output: { type: "text", text: "Olá!" },
      finishReason: "stop",
      usage: { inputTokens: 2, outputTokens: 2 },
      durationMs: 12,
    }));
    const adapters = new Map([
      [primary.key, adapter(primary, {} as SmartZapAiResult, primaryGenerate)],
      [fallback.key, adapter(fallback, {} as SmartZapAiResult, fallbackGenerate)],
    ]);

    const result = await executeAiRuntime({
      request: req,
      primary,
      fallback,
      adapterFor: (selected) => adapters.get(selected.key)!,
    });
    expect(result.status).toBe("success");
    expect(primaryGenerate).toHaveBeenCalledOnce();
    expect(fallbackGenerate).toHaveBeenCalledOnce();
    expect(fallbackGenerate.mock.calls[0]?.[0].modelKey).toBe(fallback.key);
  });

  it("não repete quando a falha é ambígua", async () => {
    const primary = model("workers_ai", "@cf/openai/gpt-oss-20b");
    const fallback = model("google", "google/gemini-3.6-flash");
    const req = request(primary);
    const failure: SmartZapAiResult = {
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      requestId: req.requestId,
      status: "error",
      provider: primary.provider,
      modelId: primary.modelId,
      error: { code: "timeout", retryable: true, ambiguous: true },
      durationMs: 5_000,
    };
    const fallbackGenerate = vi.fn(async (
      _request: SmartZapAiRequest,
      _signal: AbortSignal,
    ): Promise<SmartZapAiResult> => failure);
    const result = await executeAiRuntime({
      request: req,
      primary,
      fallback,
      adapterFor: (selected) => selected.key === primary.key
        ? adapter(primary, failure)
        : adapter(fallback, {} as SmartZapAiResult, fallbackGenerate),
    });
    expect(result).toEqual(failure);
    expect(fallbackGenerate).not.toHaveBeenCalled();
  });
});

describe("adapter único do AI binding Cloudflare", () => {
  it.each([
    ["workers_ai", "@cf/openai/gpt-oss-20b", "messages", "max_tokens"],
    ["openai", "openai/gpt-5.6-sol", "input", "max_output_tokens"],
    ["google", "google/gemini-3.6-flash", "contents", "generationConfig"],
    ["anthropic", "anthropic/claude-sonnet-5", "messages", "max_tokens"],
  ] as const)("executa %s pelo mesmo binding e pelo modelo exato", async (
    provider,
    modelId,
    contentField,
    limitField,
  ) => {
    const descriptor = model(provider, modelId);
    const req = request(descriptor);
    const run = vi.fn(async (
      _model: string,
      _payload: Record<string, unknown>,
      _options?: unknown,
    ) => ({
      choices: [{ finish_reason: "stop", message: { content: "OK" } }],
      usage: { prompt_tokens: 2, completion_tokens: 1 },
    }));
    const binding = new CloudflareAiBindingAdapter(
      descriptor,
      { run },
      "smartzap",
    );

    const result = await binding.generate(req, new AbortController().signal);

    expect(result.status).toBe("success");
    expect(run).toHaveBeenCalledOnce();
    const [calledModel, payload, options] = run.mock.calls[0]!;
    expect(calledModel).toBe(modelId);
    expect(payload).toHaveProperty(contentField);
    expect(payload).toHaveProperty(limitField);
    expect(options).toMatchObject({
      gateway: {
        id: "smartzap",
        skipCache: true,
        collectLog: false,
        metadata: {
          app: "smartzap",
          contract: SMARTZAP_AI_CONTRACT_VERSION,
          provider,
          profile: "conversation",
        },
      },
    });
  });

  it("normaliza as três famílias de resposta do catálogo Cloudflare", async () => {
    const cases = [
      {
        descriptor: model("openai", "openai/gpt-5.6-sol"),
        response: {
          output_text: "Resposta OpenAI",
          status: "completed",
          usage: { input_tokens: 4, output_tokens: 2 },
        },
      },
      {
        descriptor: model("google", "google/gemini-3.6-flash"),
        response: {
          candidates: [{
            content: { parts: [{ text: "Resposta Google" }], role: "model" },
            finishReason: "STOP",
          }],
          usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2 },
        },
      },
      {
        descriptor: model("anthropic", "anthropic/claude-sonnet-5"),
        response: {
          content: [{ type: "text", text: "Resposta Anthropic" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 4, output_tokens: 2 },
        },
      },
    ];
    for (const testCase of cases) {
      const binding = new CloudflareAiBindingAdapter(
        testCase.descriptor,
        { run: vi.fn(async () => testCase.response) },
        "smartzap",
      );
      const result = await binding.generate(
        request(testCase.descriptor),
        new AbortController().signal,
      );
      expect(result.status).toBe("success");
      if (result.status === "success") {
        expect(result.output.type).toBe("text");
        expect(result.usage).toEqual({ inputTokens: 4, outputTokens: 2 });
      }
    }
  });

  it("propaga o AbortSignal ao binding", async () => {
    const descriptor = model("anthropic", "anthropic/model-homologado");
    const req = request(descriptor);
    const run = vi.fn(async (
      _model: string,
      _payload: Record<string, unknown>,
      options?: { signal?: AbortSignal },
    ) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener(
        "abort",
        () => reject(new DOMException("Aborted", "AbortError")),
        { once: true },
      );
    }));
    const binding = new CloudflareAiBindingAdapter(
      descriptor,
      { run },
      "smartzap",
    );
    const controller = new AbortController();
    const pending = binding.generate(req, controller.signal);
    controller.abort();

    const result = await pending;
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe("timeout");
      expect(result.error.retryable).toBe(true);
      expect(result.error.ambiguous).toBe(true);
      expect(result.error.providerCode).toBe("aborterror");
    }
  });

  it.each([
    [401, "authentication", false],
    [402, "quota", false],
    [403, "permission", false],
    [429, "rate_limit", true],
    [503, "provider_unavailable", true],
  ] as const)("normaliza erro %i lançado pelo binding como %s", async (
    status,
    code,
    retryable,
  ) => {
    const descriptor = model("openai", "openai/model-homologado");
    const binding = new CloudflareAiBindingAdapter(
      descriptor,
      {
        run: vi.fn(async () => {
          throw Object.assign(new Error(`upstream HTTP ${status}`), { status });
        }),
      },
      "smartzap",
    );

    const result = await binding.generate(
      request(descriptor),
      new AbortController().signal,
    );
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(code);
      expect(result.error.retryable).toBe(retryable);
      expect(result.error.ambiguous).toBe(false);
      expect(result.error.providerStatus).toBe(status);
      expect(result.error.providerCode).toBe("error");
    }
  });

  it("valida JSON estrito localmente e rejeita propriedade extra", async () => {
    const descriptor = model("openai", "openai/gpt-5.6-sol", ["JSON_STRICT"]);
    const req = capabilityRequest(descriptor, "structured");
    const valid = new CloudflareAiBindingAdapter(
      descriptor,
      { run: vi.fn(async () => ({
        output_text: '{"status":"aprovado"}',
        status: "completed",
        usage: { input_tokens: 5, output_tokens: 4 },
      })) },
      "smartzap",
    );
    const passed = await valid.generate(req, new AbortController().signal);
    expect(passed.status).toBe("success");
    if (passed.status === "success")
      expect(passed.output).toEqual({ type: "json", value: { status: "aprovado" } });

    const invalid = new CloudflareAiBindingAdapter(
      descriptor,
      { run: vi.fn(async () => ({
        output_text: '{"status":"aprovado","segredo":"123"}',
        status: "completed",
      })) },
      "smartzap",
    );
    const failed = await invalid.generate(req, new AbortController().signal);
    expect(failed).toMatchObject({
      status: "error",
      error: { code: "invalid_response", ambiguous: false },
    });
  });

  it.each([
    ["openai", "openai/gpt-5.6-sol", {
      output: [{
        type: "function_call",
        call_id: "call-openai",
        name: "lookup_contact",
        arguments: '{"phone":"5511999999999"}',
      }],
    }],
    ["google", "google/gemini-3.6-flash", {
      candidates: [{ content: { parts: [{
        functionCall: { name: "lookup_contact", args: { phone: "5511999999999" } },
        thoughtSignature: "opaque",
      }] } }],
    }],
    ["anthropic", "anthropic/claude-sonnet-5", {
      content: [{
        type: "tool_use",
        id: "call-anthropic",
        name: "lookup_contact",
        input: { phone: "5511999999999" },
      }],
    }],
  ] as const)("normaliza chamada nativa de ferramenta de %s", async (
    provider,
    modelId,
    response,
  ) => {
    const descriptor = model(provider, modelId, ["TOOLS"]);
    const binding = new CloudflareAiBindingAdapter(
      descriptor,
      { run: vi.fn(async () => response) },
      "smartzap",
    );
    const result = await binding.generate(
      capabilityRequest(descriptor, "tools"),
      new AbortController().signal,
    );
    expect(result.status).toBe("success");
    if (result.status === "success") expect(result.output).toMatchObject({
      type: "tool_calls",
      calls: [{ name: "lookup_contact", arguments: { phone: "5511999999999" } }],
    });
  });

  it("separa resposta correta de evidência nativa de raciocínio sem expor pensamento", async () => {
    const descriptor = model("openai", "openai/gpt-5.6-sol", ["REASONING"]);
    const req = capabilityRequest(descriptor, "reasoning");
    const confirmed = new CloudflareAiBindingAdapter(
      descriptor,
      { run: vi.fn(async () => ({
        output_text: "42",
        status: "completed",
        usage: {
          input_tokens: 5,
          output_tokens: 12,
          output_tokens_details: { reasoning_tokens: 10 },
        },
      })) },
      "smartzap",
    );
    const passed = await confirmed.generate(req, new AbortController().signal);
    expect(passed).toMatchObject({
      status: "success",
      reasoning: { providerConfirmed: true, contentExposed: false },
    });

    const nativeItemWithoutMeteredTokens = new CloudflareAiBindingAdapter(
      descriptor,
      { run: vi.fn(async () => ({
        output_text: "42",
        output: [{ type: "reasoning", summary: [] }],
        status: "completed",
        usage: {
          input_tokens: 5,
          output_tokens: 2,
          output_tokens_details: { reasoning_tokens: 0 },
        },
      })) },
      "smartzap",
    );
    const nativeItemResult = await nativeItemWithoutMeteredTokens.generate(
      req,
      new AbortController().signal,
    );
    expect(nativeItemResult).toMatchObject({
      status: "success",
      reasoning: { providerConfirmed: true, contentExposed: false },
    });

    const unconfirmed = new CloudflareAiBindingAdapter(
      descriptor,
      { run: vi.fn(async () => ({ output_text: "42", status: "completed" })) },
      "smartzap",
    );
    const unconfirmedResult = await unconfirmed.generate(req, new AbortController().signal);
    expect(unconfirmedResult).toMatchObject({
      status: "success",
      reasoning: { providerConfirmed: false, contentExposed: false },
    });
  });

  it("aprova somente streaming incremental completo", async () => {
    const descriptor = model("openai", "openai/gpt-5.6-sol", ["STREAMING"]);
    const req = capabilityRequest(descriptor, "streaming");
    const encoder = new TextEncoder();
    const response = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(
          'data: {"type":"response.output_text.delta","delta":"Oi "}\n\n',
        ));
        controller.enqueue(encoder.encode(
          'data: {"type":"response.output_text.delta","delta":"mundo"}\n\n',
        ));
        controller.enqueue(encoder.encode(
          'data: {"type":"response.completed","response":{"usage":{"input_tokens":2,"output_tokens":2}}}\n\n',
        ));
        controller.close();
      },
    });
    const binding = new CloudflareAiBindingAdapter(
      descriptor,
      { run: vi.fn(async () => response) },
      "smartzap",
    );
    const result = await binding.generate(req, new AbortController().signal);
    expect(result).toMatchObject({
      status: "success",
      output: { type: "text", text: "Oi mundo" },
      streaming: { chunks: 2, completed: true },
    });
  });

  it("interpreta SSE com campo event antes do data", async () => {
    const descriptor = model("openai", "openai/gpt-5.6-sol", ["STREAMING"]);
    const req = capabilityRequest(descriptor, "streaming");
    const encoder = new TextEncoder();
    const response = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(
          'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Oi "}\n\n',
        ));
        controller.enqueue(encoder.encode(
          'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"mundo"}\n\n',
        ));
        controller.enqueue(encoder.encode(
          'event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":2,"output_tokens":2}}}\n\n',
        ));
        controller.close();
      },
    });
    const binding = new CloudflareAiBindingAdapter(
      descriptor,
      { run: vi.fn(async () => response) },
      "smartzap",
    );
    await expect(binding.generate(req, new AbortController().signal)).resolves.toMatchObject({
      status: "success",
      output: { type: "text", text: "Oi mundo" },
      streaming: { chunks: 2, completed: true },
    });
  });
});

describe("adapter REST do AI Gateway", () => {
  it("usa BYOK OpenAI sem expor a chave no corpo", async () => {
    const descriptor = model("openai", "openai/gpt-5.6-sol");
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(
      { output_text: "OK", status: "completed" },
    ), { status: 200, headers: { "content-type": "application/json" } }));
    const gateway = new CloudflareGatewayAdapter(descriptor, {
      accountId: "account-id",
      apiToken: "gateway-token",
      gatewayId: "smartzap",
      providerApiKey: "provider-secret",
    }, fetcher as typeof fetch);
    const result = await gateway.generate(request(descriptor), new AbortController().signal);
    expect(result.status).toBe("success");
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe("https://gateway.ai.cloudflare.com/v1/account-id/smartzap/openai/responses");
    expect(init?.headers).toMatchObject({
      "cf-aig-authorization": "Bearer gateway-token",
      authorization: "Bearer provider-secret",
      "cf-aig-collect-log": "false",
    });
    expect(String(init?.body)).not.toContain("provider-secret");
  });

  it("aceita somente OpenAI com Gateway autenticado e BYOK", () => {
    const ai = { run: vi.fn() };
    const baseEnv = {
      AI: ai,
      AI_GATEWAY_ID: "smartzap-staging",
      CLOUDFLARE_ACCOUNT_ID: "account-id",
      AI_GATEWAY_API_TOKEN: "gateway-token",
    } as unknown as Env;

    expect(adapterFor(
      baseEnv,
      model("openai", "openai/gpt-5.6-sol"),
      "provider-secret",
    )).toBeInstanceOf(CloudflareGatewayAdapter);
    expect(() => adapterFor(
      { ...baseEnv, AI_GATEWAY_API_TOKEN: undefined } as unknown as Env,
      model("openai", "openai/gpt-5.6-sol"),
      "provider-secret",
    )).toThrow();
    expect(() => adapterFor(
      baseEnv,
      model("anthropic", "anthropic/claude-sonnet-5"),
      "provider-secret",
    )).toThrow();
  });

  it("invoca o fetch global sem alterar o receiver nativo", async () => {
    const descriptor = model("openai", "openai/gpt-5.6-sol");
    let receiver: unknown = "não chamado";
    vi.stubGlobal("fetch", function (this: unknown) {
      receiver = this;
      return Promise.resolve(new Response(JSON.stringify({
        output_text: "OK",
        status: "completed",
      }), { status: 200, headers: { "content-type": "application/json" } }));
    });
    const gateway = new CloudflareGatewayAdapter(
      descriptor,
      { accountId: "account-id", apiToken: "secret-token", gatewayId: "smartzap", providerApiKey: "provider-secret" },
    );

    await gateway.generate(request(descriptor), new AbortController().signal);

    expect(receiver).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it("usa a API Responses da Cloudflare para modelos OpenAI", async () => {
    const descriptor = model("openai", "openai/gpt-5.6-sol");
    const fetcher = vi.fn(async (
      _input: RequestInfo | URL,
      _init?: RequestInit,
    ) => new Response(JSON.stringify({
      output: [{
        type: "message",
        content: [{ type: "output_text", text: "OK" }],
      }],
      status: "completed",
      usage: { input_tokens: 2, output_tokens: 1 },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const gateway = new CloudflareGatewayAdapter(
      descriptor,
      { accountId: "account-id", apiToken: "secret-token", gatewayId: "smartzap", providerApiKey: "provider-secret" },
      fetcher as typeof fetch,
    );

    const result = await gateway.generate(
      request(descriptor),
      new AbortController().signal,
    );

    expect(result.status).toBe("success");
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(
      "https://gateway.ai.cloudflare.com/v1/account-id/smartzap/openai/responses",
    );
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer provider-secret");
    expect(new Headers(init?.headers).get("cf-aig-authorization")).toBe("Bearer secret-token");
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      model: "gpt-5.6-sol",
      input: "Usuário: Olá",
      max_output_tokens: 100,
    });
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("messages");
  });

  it.each([
    [401, "authentication", false],
    [402, "quota", false],
    [429, "rate_limit", true],
    [503, "provider_unavailable", true],
  ])("normaliza HTTP %i como %s", async (status, code, retryable) => {
    const descriptor = model("openai", "openai/gpt-5.6-sol");
    const gateway = new CloudflareGatewayAdapter(
      descriptor,
      { accountId: "account-id", apiToken: "secret-token", gatewayId: "smartzap", providerApiKey: "provider-secret" },
      vi.fn(async () => new Response("erro privado", { status })) as typeof fetch,
    );
    const result = await gateway.generate(request(descriptor), new AbortController().signal);
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(code);
      expect(result.error.retryable).toBe(retryable);
      expect(result.error.providerStatus).toBe(status);
      expect(result.error.providerCode).toBe(`http_${status}`);
    }
  });

  it.each([
    ["spend limit exceeded", "spend_limit"],
    ["insufficient credit balance", "billing_or_credit"],
    ["model is unavailable", "model_unavailable"],
    ["too many requests", "rate_limit"],
  ])("classifica diagnóstico seguro sem devolver o body: %s", async (body, providerCode) => {
    const descriptor = model("openai", "openai/gpt-5.6-sol");
    const gateway = new CloudflareGatewayAdapter(
      descriptor,
      { accountId: "account-id", apiToken: "secret-token", gatewayId: "smartzap", providerApiKey: "provider-secret" },
      vi.fn(async () => new Response(body, { status: 429 })) as typeof fetch,
    );
    const result = await gateway.generate(request(descriptor), new AbortController().signal);
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.providerCode).toBe(providerCode);
      expect(JSON.stringify(result)).not.toContain(body);
    }
  });
});
