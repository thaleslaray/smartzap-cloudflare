import { aiModelsDb, type AiModelSelection } from "../db/ai-models";
import {
  SMARTZAP_AI_CONTRACT_VERSION,
  aiResponseFormatSchema,
  requiredCapability,
  smartZapAiRequestSchema,
  type AiMessage,
  type AiModelDescriptor,
  type SmartZapAiAdapter,
  type SmartZapAiRequest,
  type SmartZapAiResult,
} from "./contract";
import { CloudflareGatewayAdapter } from "./adapters/cloudflare-gateway";
import { CloudflareAiBindingAdapter } from "./adapters/cloudflare-ai-binding";
import {
  CodexHubAdapter,
  PrimaryWithFallbackAdapter,
  codexHubConfigured,
} from "./adapters/codex-hub";
import { executeAiRuntime } from "./runtime";
import {
  externalProviderForModel,
  providerApiKeysForModels,
} from "./provider-credentials";
import {
  AiDraftError,
  type AiConfiguration,
  type AiOperationalFailure,
  type GroundedDraftRejectionCode,
} from "./drafts";
import { normalizeProviderError } from "./adapters/normalize";
import { activeQaAiFault, type QaAiFault } from "../qa/ai-faults";

type RawInput = {
  messages?: Array<{ role?: unknown; content?: unknown; tool_call_id?: unknown }>;
  max_tokens?: unknown;
  max_completion_tokens?: unknown;
  temperature?: unknown;
  response_format?: unknown;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function featureFromOptions(options: unknown): string {
  const gateway = asRecord(asRecord(options)?.gateway);
  const metadata = asRecord(gateway?.metadata);
  return typeof metadata?.feature === "string" ? metadata.feature : "smartzap-ai";
}

function structuredResponseFormat(
  value: unknown,
  feature: string,
): SmartZapAiRequest["responseFormat"] | null {
  const format = asRecord(value);
  if (format?.type !== "json_schema") return null;
  const descriptor = asRecord(format.json_schema);
  if (!descriptor) return null;
  const nestedSchema = asRecord(descriptor.schema);
  const schema = nestedSchema ?? descriptor;
  const fallbackName = feature
    .toLowerCase()
    .replace(/[^a-z0-9._:/@-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 200) || "smartzap_output";
  const parsed = aiResponseFormatSchema.safeParse({
    type: "json",
    schemaName: typeof descriptor.name === "string" ? descriptor.name : fallbackName,
    schema,
    strict: true,
  });
  return parsed.success ? parsed.data : null;
}

export async function aiIdempotencyKey(
  feature: string,
  messages: AiMessage[],
  options?: unknown,
): Promise<string> {
  const gateway = asRecord(asRecord(options)?.gateway);
  const metadata = asRecord(gateway?.metadata);
  const supplied = typeof metadata?.idempotencyKey === "string"
    ? metadata.idempotencyKey.trim()
    : "";
  if (supplied.length >= 8 && supplied.length <= 200) return supplied;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify({ feature, messages })),
  );
  const hash = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `${feature.slice(0, 80) || "smartzap-ai"}:${hash}`;
}

function normalizedMessages(input: RawInput): AiMessage[] {
  const allowed = new Set(["system", "user", "assistant", "tool"]);
  return (input.messages ?? []).flatMap((message) => {
    const role = String(message.role ?? "");
    const content = typeof message.content === "string" ? message.content : "";
    if (!allowed.has(role) || !content.trim()) return [];
    return [{
      role: role as AiMessage["role"],
      content,
      ...(role === "tool" && typeof message.tool_call_id === "string"
        ? { toolCallId: message.tool_call_id }
        : {}),
    }];
  });
}

function groundingSources(messages: AiMessage[]): string[] {
  const sourceMessage = messages.find((message) => message.content.includes("FONTES:\n"));
  if (!sourceMessage) return [];
  const sourceBlock = sourceMessage.content
    .split("FONTES:\n", 2)[1]
    ?.split("\n\nCONVERSA:", 1)[0]
    ?.trim();
  if (!sourceBlock) return [];
  const chunks = sourceBlock
    .split(/\n(?=\[Fonte \d+\])/)
    .map((source) => source.replace(/^\[Fonte \d+\]\s*/, "").trim())
    .filter(Boolean);
  return chunks.length ? chunks.slice(0, 10) : [sourceBlock];
}

export function adapterFor(
  env: Env,
  model: AiModelDescriptor,
  providerApiKey?: string,
): SmartZapAiAdapter {
  if (model.provider !== "openai" || !providerApiKey)
    throw new AiDraftError("not_configured", false);
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const apiToken = env.AI_GATEWAY_API_TOKEN?.trim();
  if (!accountId || !apiToken) throw new AiDraftError("not_configured", false);
  return new CloudflareGatewayAdapter(model, {
    accountId,
    apiToken,
    gatewayId: env.AI_GATEWAY_ID || "smartzap",
    providerApiKey,
  });
}

function selectedAdapterFor(
  env: Env,
  model: AiModelDescriptor,
  providerApiKey?: string,
): SmartZapAiAdapter {
  // Somente a seleção integrada da suíte Workers usa o binding determinístico
  // para não gerar custo. O adapterFor exportado continua representando o
  // caminho real de staging/produção e, portanto, sempre valida Gateway + BYOK.
  if (
    env.ENVIRONMENT === "test"
    && env.AI
    && typeof env.AI.run === "function"
    && model.provider === "openai"
    && providerApiKey
  ) {
    return new CloudflareAiBindingAdapter(
      model,
      env.AI,
      env.AI_GATEWAY_ID || "smartzap",
    );
  }
  return adapterFor(env, model, providerApiKey);
}

function providerFaultAdapter(
  model: AiModelDescriptor,
  fault: Exclude<QaAiFault["kind"], "openai_invalid_key" | "ai_search_unavailable">,
): SmartZapAiAdapter {
  const failure = fault === "openai_quota_exhausted"
    ? { status: 402, providerCode: "qa_quota_exhausted" }
    : fault === "openai_rate_limited"
    ? { status: 429, providerCode: "qa_rate_limited", retryAfterMs: 1_000 }
    : fault === "openai_timeout"
    ? { timedOut: true, providerCode: "qa_timeout", ambiguous: true }
    : { status: 503, providerCode: "qa_provider_unavailable" };
  return {
    provider: model.provider,
    capabilities: new Set(model.capabilities),
    async generate(request) {
      return normalizeProviderError({
        request,
        provider: model.provider,
        modelId: model.modelId,
        durationMs: 0,
        ...failure,
      });
    },
  };
}

function qaProviderKey(
  fault: QaAiFault | null,
  providerKey: string | undefined,
): string | undefined {
  return fault?.kind === "openai_invalid_key"
    ? ["sk", "qa-invalid-key-never-stored-or-logged"].join("-")
    : providerKey;
}

class SelectedAiBinding {
  constructor(
    private readonly primary: AiModelDescriptor,
    private readonly timeoutMs: number,
    private readonly execute: (
      request: SmartZapAiRequest,
    ) => Promise<Awaited<ReturnType<typeof executeAiRuntime>>>,
    private readonly onValidationRejection?: (
      reason: GroundedDraftRejectionCode,
    ) => void,
    private readonly allowProviderRetry = true,
  ) {}

  recordValidationRejection(reason: GroundedDraftRejectionCode) {
    this.onValidationRejection?.(reason);
  }

  async run(_legacyModel: string, rawInput: unknown, options?: unknown): Promise<unknown> {
    const input = (asRecord(rawInput) ?? {}) as RawInput;
    const messages = normalizedMessages(input);
    if (!messages.length) throw new AiDraftError("provider_error", false);
    const feature = featureFromOptions(options);
    const sources = feature.includes("grounded") ? groundingSources(messages) : [];
    const requestedFormat = structuredResponseFormat(input.response_format, feature);
    const responseFormat = requestedFormat && this.primary.capabilities.includes("JSON_STRICT")
      ? requestedFormat
      : { type: "text" as const };
    const profile = responseFormat.type === "json"
      ? "structured" as const
      : sources.length ? "grounded" as const : "conversation" as const;
    const maxOutputTokens = Number(input.max_completion_tokens ?? input.max_tokens ?? 256);
    const request: SmartZapAiRequest = {
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      requestId: crypto.randomUUID(),
      idempotencyKey: await aiIdempotencyKey(feature, messages, options),
      profile,
      modelKey: this.primary.key,
      messages,
      responseFormat,
      maxOutputTokens: Number.isFinite(maxOutputTokens)
        ? Math.max(1, Math.min(8_192, Math.round(maxOutputTokens)))
        : 256,
      deadlineMs: this.timeoutMs,
      ...(typeof input.temperature === "number" ? { temperature: input.temperature } : {}),
      ...(sources.length ? { grounding: { sources } } : {}),
    };
    const result = await this.execute(request);
    if (result.status !== "success")
      throw new AiDraftError(
        result.error.code === "not_configured" ? "not_configured" : "provider_error",
        this.allowProviderRetry && result.error.retryable && !result.error.ambiguous,
        result.error.code === "not_configured"
          ? null
          : result.error.code as AiOperationalFailure,
      );
    if (result.output.type === "tool_calls") throw new AiDraftError("empty_response");
    return {
      response: result.output.type === "json" ? result.output.value : result.output.text,
      usage: {
        prompt_tokens: result.usage.inputTokens,
        completion_tokens: result.usage.outputTokens,
      },
    };
  }
}

async function configuredFor(env: Env, selection: AiModelSelection) {
  const models = [selection.primary, selection.fallback].filter(
    (model): model is AiModelDescriptor => Boolean(model),
  );
  if (!models.length || models.some((model) => model.provider !== "openai")) return false;
  if (selection.executionBackend === "codex_hub" && codexHubConfigured(env)) return true;
  const gatewayConfigured = Boolean(
    env.CLOUDFLARE_ACCOUNT_ID?.trim() && env.AI_GATEWAY_API_TOKEN?.trim(),
  );
  if (!gatewayConfigured) return false;
  const keys = await providerApiKeysForModels(env, models);
  return models.every((model) => {
    const provider = externalProviderForModel(model);
    return provider === "openai" && keys.has(provider);
  });
}

function runtimeAdapterFor(
  env: Env,
  selection: AiModelSelection,
  model: AiModelDescriptor,
  providerApiKey?: string,
): SmartZapAiAdapter {
  const byok = providerApiKey
    && env.CLOUDFLARE_ACCOUNT_ID?.trim()
    && env.AI_GATEWAY_API_TOKEN?.trim()
    ? selectedAdapterFor(env, model, providerApiKey)
    : undefined;
  if (selection.executionBackend !== "codex_hub" || !codexHubConfigured(env)) {
    if (!byok) throw new AiDraftError("not_configured", false);
    return byok;
  }
  return new PrimaryWithFallbackAdapter(
    new CodexHubAdapter(env, model, selection.reasoningEffort),
    byok,
  );
}

export async function selectedAiExecution(env: Env): Promise<{
  ai: { run(model: string, input: unknown, options?: unknown): Promise<unknown> };
  config: AiConfiguration;
  selection: AiModelSelection;
}> {
  const selection = await aiModelsDb(env.DB).selection();
  const configuredTimeout = Number(env.AI_PROVIDER_TIMEOUT_MS);
  const providerTimeoutMs = Number.isFinite(configuredTimeout)
    ? Math.max(100, Math.min(60_000, Math.round(configuredTimeout)))
    : 30_000;
  const enabled = env.AI_ENABLED === "true";
  const [configured, providerKeys, qaFault] = await Promise.all([
    configuredFor(env, selection),
    providerApiKeysForModels(env, [selection.primary, selection.fallback]),
    activeQaAiFault(env),
  ]);
  const config: AiConfiguration = {
    enabled,
    configured,
    ready: enabled && configured,
    model: selection.primary.modelId,
    gatewayId: selection.executionBackend === "codex_hub"
      ? "ea-codex-hub"
      : env.AI_GATEWAY_ID || "smartzap",
    providerTimeoutMs,
  };
  return {
    ai: new SelectedAiBinding(
      selection.primary,
      providerTimeoutMs,
      (request) => executeAiRuntime({
        request,
        primary: selection.primary,
        fallback: selection.fallback,
        adapterFor: (model) => {
          if (
            qaFault?.kind === "openai_quota_exhausted"
            || qaFault?.kind === "openai_rate_limited"
            || qaFault?.kind === "openai_timeout"
            || qaFault?.kind === "openai_provider_unavailable"
          ) return providerFaultAdapter(model, qaFault.kind);
          const provider = externalProviderForModel(model);
          return runtimeAdapterFor(
            env,
            selection,
            model,
            qaProviderKey(
              qaFault,
              provider ? providerKeys.get(provider) : undefined,
            ),
          );
        },
      }),
    ),
    config,
    selection,
  };
}

export type AiHomologationAttempt = {
  status: "success" | "refusal" | "error";
  provider: AiModelDescriptor["provider"];
  modelId: string;
  durationMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  errorCode: string | null;
  providerStatus: number | null;
  providerCode: string | null;
  validationError: GroundedDraftRejectionCode | null;
};

export function homologationAttemptFromThrownError(
  model: AiModelDescriptor,
  startedAt: number,
  error: unknown,
): AiHomologationAttempt {
  const errorName = error && typeof error === "object" && "name" in error
    ? String(error.name)
    : "";
  const errorCode = error instanceof AiDraftError
    ? error.code
    : errorName === "AbortError"
      ? "timeout"
      : "provider_error";
  return {
    status: "error",
    provider: model.provider,
    modelId: model.modelId,
    durationMs: Math.max(0, Date.now() - startedAt),
    inputTokens: null,
    outputTokens: null,
    errorCode,
    providerStatus: null,
    providerCode: errorName
      ? errorName.toLowerCase().replace(/[^a-z0-9_.:-]+/g, "_").slice(0, 80)
      : "thrown_error",
    validationError: null,
  };
}

/**
 * Execução explícita, sem fallback, para a matriz de homologação. A função
 * aceita candidate/rejected para permitir primeira prova e reteste, mas não é
 * exportada por nenhuma rota produtiva. A rota chamadora exige staging/test e
 * a chave mutável de QA.
 */
export async function homologationAiExecution(
  env: Env,
  modelKey: string,
): Promise<{
  ai: { run(model: string, input: unknown, options?: unknown): Promise<unknown> };
  config: AiConfiguration;
  model: AiModelDescriptor;
  attempts: AiHomologationAttempt[];
}> {
  const model = await aiModelsDb(env.DB).get(modelKey);
  if (!model || model.status === "unavailable")
    throw new Error("modelo não está disponível para homologação");
  const configuredTimeout = Number(env.AI_PROVIDER_TIMEOUT_MS);
  const providerTimeoutMs = Number.isFinite(configuredTimeout)
    ? Math.max(100, Math.min(60_000, Math.round(configuredTimeout)))
    : 30_000;
  const attempts: AiHomologationAttempt[] = [];
  const providerKeys = await providerApiKeysForModels(env, [model]);
  const externalProvider = externalProviderForModel(model);
  if (externalProvider !== "openai" || !providerKeys.has("openai"))
    throw new Error("adicione e valide sua chave OpenAI antes da homologação");
  let explicitAdapter: SmartZapAiAdapter | null = null;
  const ai = new SelectedAiBinding(
    model,
    providerTimeoutMs,
    async (request) => {
      const startedAt = Date.now();
      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        Math.max(1, request.deadlineMs),
      );
      try {
        explicitAdapter ??= adapterFor(
          env,
          model,
          externalProvider ? providerKeys.get(externalProvider) : undefined,
        );
        const result = await explicitAdapter.generate(request, controller.signal);
        attempts.push({
          status: result.status,
          provider: result.provider ?? model.provider,
          modelId: result.modelId ?? model.modelId,
          durationMs: result.durationMs,
          inputTokens: result.status === "success" ? result.usage.inputTokens : null,
          outputTokens: result.status === "success" ? result.usage.outputTokens : null,
          errorCode: result.status === "success" ? null : result.error.code,
          providerStatus: result.status === "success"
            ? null
            : result.error.providerStatus ?? null,
          providerCode: result.status === "success"
            ? null
            : result.error.providerCode ?? null,
          validationError: null,
        });
        return result;
      } catch (error) {
        attempts.push(homologationAttemptFromThrownError(model, startedAt, error));
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    },
    (reason) => {
      const latest = attempts.at(-1);
      if (latest) latest.validationError = reason;
    },
    false,
  );
  return {
    ai,
    config: {
      enabled: true,
      configured: true,
      ready: true,
      model: model.modelId,
      gatewayId: env.AI_GATEWAY_ID || "smartzap",
      providerTimeoutMs,
    },
    model,
    attempts,
  };
}

/**
 * Executa exatamente uma capacidade avançada contra exatamente um modelo.
 * Não há fallback, cache nem promoção implícita. A capacidade é adicionada
 * apenas ao descriptor efêmero do adapter; o catálogo persistente só muda
 * quando a matriz completa é registrada em outra chamada protegida.
 */
export async function homologationCapabilityExecution(
  env: Env,
  modelKey: string,
  rawRequest: SmartZapAiRequest,
): Promise<SmartZapAiResult> {
  const request = smartZapAiRequestSchema.parse(rawRequest);
  if (request.modelKey !== modelKey)
    throw new Error("requisição não corresponde ao modelo solicitado");
  if (!["structured", "tools", "reasoning", "streaming"].includes(request.profile))
    throw new Error("perfil não pertence à homologação avançada");

  const model = await aiModelsDb(env.DB).get(modelKey);
  if (!model || model.status === "unavailable")
    throw new Error("modelo não está disponível para homologação");
  const capability = requiredCapability(request.profile);
  const ephemeralModel: AiModelDescriptor = {
    ...model,
    capabilities: [...new Set([...model.capabilities, capability])],
  };
  const selection = await aiModelsDb(env.DB).selection();
  let adapter: SmartZapAiAdapter;
  if (selection.executionBackend === "codex_hub") {
    if (!codexHubConfigured(env)) throw new Error("o EA Codex Hub não está instalado neste app");
    adapter = new CodexHubAdapter(env, ephemeralModel, selection.reasoningEffort);
  } else {
    const providerKeys = await providerApiKeysForModels(env, [ephemeralModel]);
    const externalProvider = externalProviderForModel(ephemeralModel);
    if (externalProvider !== "openai" || !providerKeys.has("openai"))
      throw new Error("adicione e valide sua chave OpenAI antes da homologação");
    adapter = adapterFor(
      env,
      ephemeralModel,
      externalProvider ? providerKeys.get(externalProvider) : undefined,
    );
  }
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    Math.max(1, request.deadlineMs),
  );
  try {
    return await adapter.generate(request, controller.signal);
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Prova curta e sem dados do cliente para o botão "Testar modelo". O teste
 * executa somente o modelo solicitado, sem fallback, para não mascarar uma
 * configuração inválida com a resposta de outro provider.
 */
export async function probeAvailableAiModel(
  env: Env,
  modelKey: string,
  providerApiKeyOverride?: string,
) {
  const model = await aiModelsDb(env.DB).get(modelKey);
  if (
    !model
    || model.status === "unavailable"
    || (model.status !== "available" && !providerApiKeyOverride)
  )
    throw new Error("somente modelos homologados podem ser testados");
  const configuredTimeout = Number(env.AI_PROVIDER_TIMEOUT_MS);
  const deadlineMs = Number.isFinite(configuredTimeout)
    ? Math.max(100, Math.min(30_000, Math.round(configuredTimeout)))
    : 15_000;
  const request: SmartZapAiRequest = {
    contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
    requestId: crypto.randomUUID(),
    idempotencyKey: `model-probe:${crypto.randomUUID()}`,
    profile: "conversation",
    modelKey: model.key,
    messages: [
      { role: "system", content: "Responda somente com a palavra OK." },
      { role: "user", content: "Teste técnico de disponibilidade." },
    ],
    responseFormat: { type: "text" },
    // Modelos com raciocínio interno, como o GPT OSS, podem consumir dezenas
    // de tokens antes de emitir o primeiro token visível. Um limite de 16
    // fazia o probe terminar sem texto mesmo quando o modelo estava saudável.
    maxOutputTokens: 128,
    deadlineMs,
    temperature: 0,
  };
  const selection = await aiModelsDb(env.DB).selection();
  if (
    !providerApiKeyOverride
    && selection.executionBackend === "codex_hub"
    && codexHubConfigured(env)
  ) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), deadlineMs);
    try {
      return await new CodexHubAdapter(env, model, selection.reasoningEffort)
        .generate(request, controller.signal);
    } finally {
      clearTimeout(timeout);
    }
  }
  const provider = externalProviderForModel(model);
  const keys = providerApiKeyOverride
    ? new Map(provider ? [[provider, providerApiKeyOverride]] : [])
    : await providerApiKeysForModels(env, [model]);
  if (provider !== "openai" || !keys.has("openai"))
    throw new Error("adicione e valide sua chave OpenAI antes de testar o modelo");
  if (model.status !== "available" && providerApiKeyOverride) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), deadlineMs);
    try {
      return await adapterFor(env, model, providerApiKeyOverride)
        .generate(request, controller.signal);
    } finally {
      clearTimeout(timeout);
    }
  }
  return executeAiRuntime({
    request,
    primary: model,
    fallback: null,
    adapterFor: (selected) => adapterFor(
      env,
      selected,
      provider ? keys.get(provider) : undefined,
    ),
  });
}

/**
 * Diagnóstico integrado: usa fontes realmente recuperadas pelo AI Search e
 * executa o perfil grounded no modelo principal, sempre pelo Gateway. Não usa
 * fallback e não envia conteúdo de conversa ou dados de cliente.
 */
export async function probeGroundedAiModel(
  env: Env,
  modelKey: string,
  sources: string[],
) {
  const model = await aiModelsDb(env.DB).get(modelKey);
  if (!model || model.status !== "available" || model.provider !== "openai")
    throw new Error("somente modelos OpenAI homologados podem executar o diagnóstico");
  const configuredTimeout = Number(env.AI_PROVIDER_TIMEOUT_MS);
  const deadlineMs = Number.isFinite(configuredTimeout)
    ? Math.max(100, Math.min(30_000, Math.round(configuredTimeout)))
    : 15_000;
  const safeSources = sources.map((source) => source.trim()).filter(Boolean).slice(0, 10);
  if (!safeSources.length) throw new Error("o diagnóstico exige uma fonte recuperada");
  const request: SmartZapAiRequest = {
    contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
    requestId: crypto.randomUUID(),
    idempotencyKey: `grounded-probe:${crypto.randomUUID()}`,
    profile: "grounded",
    modelKey: model.key,
    messages: [
      { role: "system", content: "Leia as fontes fornecidas e responda somente FONTE_OK." },
      { role: "user", content: "Confirme que a fonte foi recebida." },
    ],
    responseFormat: { type: "text" },
    grounding: { sources: safeSources },
    maxOutputTokens: 128,
    deadlineMs,
    temperature: 0,
  };
  const selection = await aiModelsDb(env.DB).selection();
  if (selection.executionBackend === "codex_hub" && codexHubConfigured(env)) {
    return executeAiRuntime({
      request,
      primary: model,
      fallback: null,
      adapterFor: (selected) => new CodexHubAdapter(env, selected, selection.reasoningEffort),
    });
  }
  const keys = await providerApiKeysForModels(env, [model]);
  if (!keys.has("openai"))
    throw new Error("adicione e valide sua chave OpenAI antes do diagnóstico");
  return executeAiRuntime({
    request,
    primary: model,
    fallback: null,
    adapterFor: (selected) => adapterFor(env, selected, keys.get("openai")),
  });
}
