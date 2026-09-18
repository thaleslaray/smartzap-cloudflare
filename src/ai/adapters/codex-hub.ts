import {
  SMARTZAP_AI_CONTRACT_VERSION,
  requiredCapability,
  type AiCapability,
  type AiModelDescriptor,
  type SmartZapAiAdapter,
  type SmartZapAiRequest,
  type SmartZapAiResult,
} from "../contract";
import { validateJsonSchema } from "../json-schema";

type CodexHubResponse<T> = {
  ok: boolean;
  data?: T;
  error?: { code?: string; message?: string };
};

type CodexGeneration = {
  text: string;
  model: string;
  reasoningEffort: string | null;
  usage?: unknown;
};

type CodexHubCapability = "compose" | "classify";

export type CodexHubStatus = {
  apiVersion: "v1";
  releaseVersion: string;
  imageDigest: string;
  connection: {
    status: "disconnected" | "authorizing" | "connected" | "reauth_required";
    maskedEmail: string | null;
    plan: string | null;
  };
};

type CodexHubEnv = Pick<SmartZapEnv,
  "EA_CODEX_HUB" | "EA_CODEX_CONSUMER_ID" | "EA_CODEX_CONSUMER_TOKEN"
  | "EA_CODEX_INSTALLATION_ID" | "EA_CODEX_WORKER_NAME"
>;

export function codexHubConfigured(env: CodexHubEnv): boolean {
  return Boolean(
    env.EA_CODEX_HUB
    && /^consumer_[a-f0-9]{32}$/.test(env.EA_CODEX_CONSUMER_ID ?? "")
    && /^[a-z0-9][a-z0-9_-]{7,127}$/.test(env.EA_CODEX_INSTALLATION_ID ?? "")
    && /^[a-z][a-z0-9-]{0,62}$/.test(env.EA_CODEX_WORKER_NAME ?? "")
    && (env.EA_CODEX_CONSUMER_TOKEN?.length ?? 0) >= 32
  );
}

async function hubCall<T>(
  env: CodexHubEnv,
  path: string,
  method: string,
  value?: unknown,
  signal?: AbortSignal,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  if (!codexHubConfigured(env)) throw new CodexHubError("not_configured", 503);
  const response = await env.EA_CODEX_HUB!.fetch(new Request(`https://ea-codex-hub.internal${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.EA_CODEX_CONSUMER_TOKEN}`,
      "content-type": "application/json",
      "x-ea-codex-api": "v1",
      "x-ea-consumer-id": env.EA_CODEX_CONSUMER_ID!,
      ...extraHeaders,
    },
    body: value === undefined ? undefined : JSON.stringify(value),
    signal,
  }));
  const body = await response.json<CodexHubResponse<T>>().catch(() => null);
  if (!response.ok || !body?.ok || body.data === undefined) {
    throw new CodexHubError(body?.error?.code ?? `hub_http_${response.status}`, response.status);
  }
  return body.data;
}

export class CodexHubError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(code);
    this.name = "CodexHubError";
  }
}

export function readCodexHubStatus(env: CodexHubEnv): Promise<CodexHubStatus> {
  return hubCall(env, "/v1/status", "GET");
}

export function listCodexHubModels<T = unknown>(env: CodexHubEnv): Promise<T> {
  return hubCall(env, "/v1/models", "POST", {});
}

export function startCodexHubLogin<T = { loginId: string; verificationUrl: string; userCode: string }>(env: CodexHubEnv): Promise<T> {
  return hubCall(env, "/v1/auth/login", "POST", {});
}

export function readCodexHubLogin<T = unknown>(env: CodexHubEnv, loginId: string): Promise<T> {
  return hubCall(env, "/v1/auth/login/status", "POST", { loginId });
}

export function disconnectCodexHub<T = { disconnected: true }>(env: CodexHubEnv): Promise<T> {
  return hubCall(env, "/v1/auth", "DELETE", undefined, undefined, {
    "x-ea-confirm-global-logout": "true",
  });
}

function modelForCodex(modelId: string): string {
  return modelId.replace(/^openai\//, "");
}

function promptFor(request: SmartZapAiRequest): { system: string; user: string } {
  const baseSystem = request.messages
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n") || "Responda em português brasileiro e siga as instruções do usuário.";
  const conversation = request.messages
    .filter((message) => message.role !== "system")
    .map((message) => `${message.role.toUpperCase()}: ${message.content}`)
    .join("\n\n");
  const grounding = request.grounding?.sources.length
    ? `\n\nFONTES AUTORIZADAS:\n${request.grounding.sources.map((source, index) => `[${index + 1}] ${source}`).join("\n\n")}`
    : "";
  if (request.responseFormat.type !== "json") {
    return { system: baseSystem, user: `${conversation}${grounding}`.trim() };
  }
  const schema = JSON.stringify(request.responseFormat.schema);
  return {
    system: `${baseSystem}\n\nResponda somente com um objeto JSON válido, sem Markdown ou texto adicional. O objeto deve obedecer exatamente ao JSON Schema fornecido.`,
    user: `${conversation}${grounding}\n\nJSON_SCHEMA (${request.responseFormat.schemaName}):\n${schema}`.trim(),
  };
}

function hubCapability(request: SmartZapAiRequest): CodexHubCapability {
  return request.profile === "structured" ? "classify" : "compose";
}

function structuredOutput(request: SmartZapAiRequest, text: string): Record<string, unknown> | null {
  if (request.responseFormat.type !== "json") return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (!validateJsonSchema(request.responseFormat.schema, parsed).ok) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function usage(value: unknown): { inputTokens: number | null; outputTokens: number | null; reasoningTokens?: number | null } {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const input = raw.inputTokens ?? raw.input_tokens;
  const output = raw.outputTokens ?? raw.output_tokens;
  const reasoning = raw.reasoningTokens ?? raw.reasoning_tokens;
  return {
    inputTokens: typeof input === "number" ? input : null,
    outputTokens: typeof output === "number" ? output : null,
    ...(typeof reasoning === "number" ? { reasoningTokens: reasoning } : {}),
  };
}

function failure(request: SmartZapAiRequest, model: AiModelDescriptor, error: unknown, startedAt: number): SmartZapAiResult {
  const hub = error instanceof CodexHubError ? error : null;
  const code = hub?.code ?? (error instanceof DOMException && error.name === "AbortError" ? "timeout" : "hub_unavailable");
  const mapped = code === "auth_expired" || code === "unauthorized" ? "authentication"
    : code === "limit_reached" || code === "rate_limited" ? "rate_limit"
      : code === "timeout" ? "timeout"
        : code === "invalid_input" ? "invalid_request"
          : code === "invalid_response" ? "invalid_response"
            : code === "unsupported_capability" || code === "capability_not_allowed" ? "unsupported_capability"
          : code === "not_configured" ? "not_configured"
            : "provider_unavailable";
  return {
    contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
    requestId: request.requestId,
    status: "error",
    provider: model.provider,
    modelId: model.modelId,
    error: {
      code: mapped,
      retryable: !["authentication", "invalid_request", "not_configured", "unsupported_capability"].includes(mapped),
      ambiguous: mapped === "timeout",
      ...(hub?.status && hub.status >= 400 && hub.status <= 599 ? { providerStatus: hub.status } : {}),
      providerCode: code.replace(/[^a-z0-9_.:-]+/g, "_").slice(0, 80),
    },
    durationMs: Math.max(0, Date.now() - startedAt),
  };
}

export class CodexHubAdapter implements SmartZapAiAdapter {
  readonly provider;
  readonly capabilities: ReadonlySet<AiCapability>;

  constructor(
    private readonly env: CodexHubEnv,
    private readonly model: AiModelDescriptor,
    private readonly reasoningEffort: "low" | "medium" | "high",
  ) {
    this.provider = model.provider;
    this.capabilities = new Set<AiCapability>(model.capabilities.filter(
      (item) => item === "TEXT_BASIC" || item === "GROUNDING" || item === "JSON_STRICT",
    ));
  }

  async generate(request: SmartZapAiRequest, signal: AbortSignal): Promise<SmartZapAiResult> {
    const startedAt = Date.now();
    if (!this.capabilities.has(requiredCapability(request.profile))) {
      return failure(request, this.model, new CodexHubError("unsupported_capability", 400), startedAt);
    }
    try {
      const result = await hubCall<CodexGeneration>(this.env, "/v1/generate", "POST", {
        schemaVersion: 1,
        consumerId: this.env.EA_CODEX_CONSUMER_ID,
        installationId: this.env.EA_CODEX_INSTALLATION_ID,
        requestId: `request_${request.requestId.replaceAll("-", "")}`,
        capability: hubCapability(request),
        model: modelForCodex(this.model.modelId),
        reasoningEffort: this.reasoningEffort,
        timeoutMs: Math.min(120_000, Math.max(1_000, request.deadlineMs)),
        payload: promptFor(request),
      }, signal);
      if (!result.text?.trim()) throw new CodexHubError("invalid_response", 502);
      const text = result.text.trim();
      const json = structuredOutput(request, text);
      if (request.responseFormat.type === "json" && !json) {
        throw new CodexHubError("invalid_response", 502);
      }
      return {
        contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
        requestId: request.requestId,
        status: "success",
        provider: this.model.provider,
        modelId: result.model || this.model.modelId,
        output: json ? { type: "json", value: json } : { type: "text", text },
        finishReason: "stop",
        usage: usage(result.usage),
        durationMs: Math.max(0, Date.now() - startedAt),
      };
    } catch (error) {
      return failure(request, this.model, error, startedAt);
    }
  }
}

export class PrimaryWithFallbackAdapter implements SmartZapAiAdapter {
  readonly provider;
  readonly capabilities;

  constructor(
    private readonly primary: SmartZapAiAdapter,
    private readonly fallback?: SmartZapAiAdapter,
  ) {
    this.provider = primary.provider;
    this.capabilities = primary.capabilities;
  }

  async generate(request: SmartZapAiRequest, signal: AbortSignal): Promise<SmartZapAiResult> {
    const result = await this.primary.generate(request, signal);
    if (result.status === "success" || !this.fallback || signal.aborted) return result;
    const safeToFallback = !result.error.ambiguous
      && (result.error.retryable || result.error.code === "authentication" || result.error.code === "not_configured");
    if (!safeToFallback) return result;
    return this.fallback.generate(request, signal);
  }
}
