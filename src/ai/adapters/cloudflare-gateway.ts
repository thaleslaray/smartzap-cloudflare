import {
  assertAdapterSupports,
  type AiCapability,
  type AiModelDescriptor,
  type SmartZapAiAdapter,
  type SmartZapAiRequest,
  type SmartZapAiResult,
} from "../contract";
import {
  normalizeChatCompletion,
  normalizeProviderError,
  normalizeStreamingResponse,
} from "./normalize";
import {
  cloudflareProviderPayload,
} from "./cloudflare-ai-binding";

export type CloudflareGatewayCredentials = {
  accountId: string;
  apiToken: string;
  gatewayId: string;
  providerApiKey?: string;
};

function nativeModelId(model: AiModelDescriptor): string {
  const separator = model.modelId.indexOf("/");
  return separator >= 0 ? model.modelId.slice(separator + 1) : model.modelId;
}

function endpointFor(
  credentials: CloudflareGatewayCredentials,
  _model: AiModelDescriptor,
  _request: SmartZapAiRequest,
) {
  const base = `https://gateway.ai.cloudflare.com/v1/${encodeURIComponent(credentials.accountId)}/${encodeURIComponent(credentials.gatewayId)}`;
  return `${base}/openai/responses`;
}

function requestBodyFor(
  credentials: CloudflareGatewayCredentials,
  model: AiModelDescriptor,
  request: SmartZapAiRequest,
) {
  void credentials;
  return { model: nativeModelId(model), ...cloudflareProviderPayload(model, request) };
}

function requestHeadersFor(
  credentials: CloudflareGatewayCredentials,
  model: AiModelDescriptor,
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "cf-aig-collect-log": "false",
    "cf-aig-skip-cache": "true",
  };
  if (!credentials.providerApiKey) throw new Error("chave OpenAI não configurada");
  headers["cf-aig-authorization"] = `Bearer ${credentials.apiToken}`;
  headers.authorization = `Bearer ${credentials.providerApiKey}`;
  return headers;
}

type SafeProviderError = {
  providerCode: string;
  retryAfterMs?: number;
};

const ERROR_BODY_LIMIT_BYTES = 4_096;

/**
 * Classifica somente categorias operacionais fixas. O corpo bruto da
 * Cloudflare/provider nunca entra no resultado, nos logs ou na evidência.
 */
async function safeProviderError(response: Response): Promise<SafeProviderError> {
  let body = "";
  try {
    body = (await response.clone().text())
      .slice(0, ERROR_BODY_LIMIT_BYTES)
      .toLocaleLowerCase("en-US");
  } catch {
    // A classificação por HTTP continua disponível sem consumir o body.
  }

  const providerCode = (() => {
    if (/spend[ _-]?limit|budget[ _-]?(?:limit|exceeded)/.test(body))
      return "spend_limit";
    if (/insufficient[ _-]?(?:credit|quota)|credit balance|billing/.test(body))
      return "billing_or_credit";
    if (/invalid[ _-]?(?:token|api key)|unauthenticated|authentication/.test(body))
      return "authentication";
    if (/permission|forbidden|not authorized|workers ai.*read/.test(body))
      return "permission";
    if (/model.*(?:not found|unavailable|unsupported)|unknown model/.test(body))
      return "model_unavailable";
    if (/rate[ _-]?limit|too many requests/.test(body)) return "rate_limit";
    if (/invalid[ _-]?request|validation|malformed/.test(body))
      return "invalid_request";
    return `http_${response.status}`;
  })();

  return {
    providerCode,
    ...(retryAfter(response) ? { retryAfterMs: retryAfter(response) } : {}),
  };
}

function retryAfter(response: Response): number | undefined {
  const seconds = Number(response.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0
    ? Math.min(3_600_000, Math.round(seconds * 1_000))
    : undefined;
}

export class CloudflareGatewayAdapter implements SmartZapAiAdapter {
  readonly provider;
  readonly capabilities: ReadonlySet<AiCapability>;

  constructor(
    private readonly model: AiModelDescriptor,
    private readonly credentials: CloudflareGatewayCredentials,
    // O fetch global do runtime Cloudflare não pode ser chamado como método do
    // adapter (`this.fetcher()`), pois isso altera o receiver nativo. A função
    // intermediária preserva a chamada global e mantém a injeção nos testes.
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
  ) {
    if (model.provider !== "openai")
      throw new Error("somente modelos OpenAI são suportados nesta versão");
    if (!credentials.providerApiKey)
      throw new Error("chave OpenAI não configurada");
    this.provider = model.provider;
    this.capabilities = new Set(model.capabilities);
  }

  async generate(
    request: SmartZapAiRequest,
    signal: AbortSignal,
  ): Promise<SmartZapAiResult> {
    const startedAt = Date.now();
    try {
      assertAdapterSupports(this, request);
      if (request.modelKey !== this.model.key)
        throw new Error("modelo da requisição não corresponde ao adapter");
      const response = await this.fetcher(
        endpointFor(this.credentials, this.model, request),
        {
          method: "POST",
          signal,
          headers: requestHeadersFor(this.credentials, this.model),
          body: JSON.stringify(requestBodyFor(this.credentials, this.model, request)),
        },
      );
      if (!response.ok) {
        const classified = await safeProviderError(response);
        return normalizeProviderError({
          request,
          provider: this.provider,
          modelId: this.model.modelId,
          durationMs: Date.now() - startedAt,
          status: response.status,
          ...classified,
        });
      }
      if (request.profile === "streaming")
        return normalizeStreamingResponse({
          request,
          provider: this.provider,
          modelId: this.model.modelId,
          response,
          startedAt,
          signal,
        });
      const envelope = await response.json() as {
        success?: boolean;
        result?: unknown;
      };
      if (envelope.success === false)
        return normalizeProviderError({
          request,
          provider: this.provider,
          modelId: this.model.modelId,
          durationMs: Date.now() - startedAt,
          status: 502,
          providerCode: "invalid_gateway_envelope",
        });
      return normalizeChatCompletion({
        request,
        provider: this.provider,
        modelId: this.model.modelId,
        response: envelope,
        durationMs: Date.now() - startedAt,
      });
    } catch (error) {
      return normalizeProviderError({
        request,
        provider: this.provider,
        modelId: this.model.modelId,
        durationMs: Date.now() - startedAt,
        timedOut: signal.aborted || (error instanceof DOMException && error.name === "AbortError"),
        providerCode: signal.aborted ? "timeout" : "gateway_transport_error",
      });
    }
  }
}
