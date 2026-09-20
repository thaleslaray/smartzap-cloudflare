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

/**
 * O binding `AI` aceita tanto modelos Workers AI (`@cf/...`) quanto modelos
 * de terceiros publicados no catálogo da Cloudflare (`openai/...`,
 * `anthropic/...`, `google/...`). Esses identificadores sao os IDs do catalogo
 * usados pelo AI binding/REST API; endpoints de compatibilidade podem usar
 * namespaces diferentes. O AI Gateway e o modo de cobranca
 * são configurados na própria conta Cloudflare, sem SDK ou token de provider
 * no runtime padrão do SmartZap.
 */
export type CloudflareAiBinding = {
  run(
    model: string,
    input: Record<string, unknown>,
    options?: {
      signal?: AbortSignal;
      gateway?: {
        id: string;
        skipCache?: boolean;
        collectLog?: boolean;
        metadata?: Record<string, string | number | boolean | null>;
      };
    },
  ): Promise<unknown>;
};

function messagesFor(request: SmartZapAiRequest) {
  if (!request.grounding) return request.messages;
  return [
    request.messages[0],
    {
      role: "system" as const,
      content: `Use exclusivamente estas fontes delimitadas:\n<fontes>\n${request.grounding.sources.join("\n\n")}\n</fontes>`,
    },
    ...request.messages.slice(1),
  ];
}

function splitSystemMessages(request: SmartZapAiRequest) {
  const messages = messagesFor(request);
  return {
    system: messages
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n\n"),
    conversation: messages.filter((message) => message.role !== "system"),
  };
}

function transcript(request: SmartZapAiRequest) {
  const { conversation } = splitSystemMessages(request);
  return conversation
    .map((message) => `${message.role === "assistant" ? "Assistente" : "Usuário"}: ${message.content}`)
    .join("\n\n");
}

function anthropicMessages(request: SmartZapAiRequest) {
  const { conversation } = splitSystemMessages(request);
  const normalized: Array<{ role: "user" | "assistant"; content: string }> = [];
  for (const message of conversation) {
    const role = message.role === "assistant" ? "assistant" : "user";
    const previous = normalized.at(-1);
    if (previous?.role === role) previous.content += `\n\n${message.content}`;
    else normalized.push({ role, content: message.content });
  }
  return normalized;
}

export function cloudflareProviderPayload(
  model: AiModelDescriptor,
  request: SmartZapAiRequest,
) {
  const { system, conversation } = splitSystemMessages(request);
  if (model.provider === "openai") {
    return {
      input: transcript(request),
      ...(system ? { instructions: system } : {}),
      max_output_tokens: request.maxOutputTokens,
      ...(request.responseFormat.type === "json"
        ? {
            text: {
              format: {
                type: "json_schema",
                name: request.responseFormat.schemaName,
                schema: request.responseFormat.schema,
                strict: true,
              },
            },
          }
        : {}),
      ...(request.tools?.length
        ? {
            tools: request.tools.map((tool) => ({
              type: "function",
              name: tool.name,
              description: tool.description,
              parameters: tool.inputSchema,
              strict: true,
            })),
            tool_choice: "required",
            parallel_tool_calls: false,
          }
        : {}),
      ...(request.reasoning
        ? { reasoning: { effort: request.reasoning.effort } }
        : {}),
      ...(request.profile === "streaming" ? { stream: true } : {}),
      // A família GPT-5.6 Sol rejeita `temperature` na API Responses. O
      // contrato do SmartZap continua aceitando a preferência para modelos que
      // a suportam, mas o adapter remove a opção incompatível deste provider.
    };
  }
  if (model.provider === "google") {
    const latestFlash = model.modelId === "google/gemini-3.6-flash";
    return {
      contents: conversation.map((message) => ({
        role: message.role === "assistant" ? "model" : "user",
        parts: [{ text: message.content }],
      })),
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      generationConfig: {
        maxOutputTokens: request.maxOutputTokens,
        // Gemini 3.6 Flash usa thinking `medium` por padrão e contabiliza os
        // tokens de raciocínio dentro do limite de saída. Para respostas curtas
        // de atendimento, `minimal` evita frases cortadas. Os parâmetros de
        // amostragem foram descontinuados nessa família e não são enviados.
        ...(latestFlash
          ? { thinkingConfig: { thinkingLevel: "minimal" } }
          : request.temperature === undefined
            ? {}
            : { temperature: request.temperature }),
        ...(request.responseFormat.type === "json"
          ? {
              responseMimeType: "application/json",
              responseJsonSchema: request.responseFormat.schema,
            }
          : {}),
        ...(request.reasoning
          ? {
              thinkingConfig: {
                thinkingLevel: request.reasoning.effort,
                includeThoughts: false,
              },
            }
          : {}),
      },
      ...(request.tools?.length
        ? {
            tools: [{
              functionDeclarations: request.tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                parametersJsonSchema: tool.inputSchema,
              })),
            }],
            toolConfig: {
              functionCallingConfig: {
                mode: "ANY",
                allowedFunctionNames: request.tools.map((tool) => tool.name),
              },
            },
          }
        : {}),
      ...(request.profile === "streaming" ? { stream: true } : {}),
    };
  }
  if (model.provider === "anthropic") {
    const latestSonnet = model.modelId === "anthropic/claude-sonnet-5";
    return {
      messages: anthropicMessages(request),
      ...(system ? { system } : {}),
      max_tokens: request.maxOutputTokens,
      ...(request.responseFormat.type === "json" || request.reasoning
        ? {
            output_config: {
              ...(request.responseFormat.type === "json"
                ? {
                    format: {
                      type: "json_schema",
                      schema: request.responseFormat.schema,
                    },
                  }
                : {}),
              ...(request.reasoning ? { effort: request.reasoning.effort } : {}),
            },
          }
        : {}),
      ...(request.tools?.length
        ? {
            tools: request.tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              input_schema: tool.inputSchema,
              strict: true,
            })),
            tool_choice: { type: "any", disable_parallel_tool_use: true },
          }
        : {}),
      ...(request.reasoning
        ? {
            // O schema oficial do Claude Sonnet 5 documenta somente
            // `type: adaptive`. O adapter descarta blocos internos de thinking
            // na normalização e nunca os devolve ao produto.
            thinking: { type: "adaptive" },
          }
        : {}),
      ...(request.profile === "streaming" ? { stream: true } : {}),
      // Claude Sonnet 5 rejeita `temperature`; normalize somente esse modelo
      // para manter compatibilidade com versões anteriores que ainda aceitam
      // o parâmetro.
      ...(latestSonnet || request.temperature === undefined
        ? {}
        : { temperature: request.temperature }),
    };
  }
  return {
    messages: messagesFor(request),
    max_tokens: request.maxOutputTokens,
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
    ...(request.responseFormat.type === "json"
      ? {
          response_format: {
            type: "json_schema",
            json_schema: {
              name: request.responseFormat.schemaName,
              schema: request.responseFormat.schema,
              strict: true,
            },
          },
        }
      : {}),
    ...(request.tools?.length
      ? {
          tools: request.tools.map((tool) => ({
            type: "function",
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.inputSchema,
              strict: true,
            },
          })),
          tool_choice: "required",
        }
      : {}),
    ...(request.reasoning ? { reasoning: { effort: request.reasoning.effort } } : {}),
    ...(request.profile === "streaming" ? { stream: true } : {}),
  };
}

/**
 * Contrato comum dos endpoints REST atuais da Cloudflare
 * (`/ai/v1/chat/completions`). Ele é usado somente para modelos externos.
 *
 * O endpoint traduz o mesmo schema OpenAI-compatible para OpenAI, Google e
 * Anthropic. Recursos que o modelo não suporta continuam falhando no provider
 * e não são promovidos pelo catálogo do SmartZap.
 */
export function cloudflareChatCompletionPayload(
  request: SmartZapAiRequest,
) {
  return {
    messages: messagesFor(request),
    max_tokens: request.maxOutputTokens,
    ...(request.responseFormat.type === "json"
      ? {
          response_format: {
            type: "json_schema",
            json_schema: {
              name: request.responseFormat.schemaName,
              schema: request.responseFormat.schema,
              strict: true,
            },
          },
        }
      : {}),
    ...(request.tools?.length
      ? {
          tools: request.tools.map((tool) => ({
            type: "function",
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.inputSchema,
              strict: true,
            },
          })),
          tool_choice: "required",
          parallel_tool_calls: false,
        }
      : {}),
    ...(request.reasoning
      ? { reasoning_effort: request.reasoning.effort }
      : {}),
    ...(request.profile === "streaming" ? { stream: true } : {}),
  };
}

function statusFromBindingError(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const value = error as Record<string, unknown>;
  for (const candidate of [value.status, value.statusCode, value.httpStatus]) {
    const status = Number(candidate);
    if (Number.isInteger(status) && status >= 400 && status <= 599) return status;
  }
  const message = error instanceof Error ? error.message : "";
  const matched = message.match(/(?:^|\D)(4\d{2}|5\d{2})(?:\D|$)/);
  return matched ? Number(matched[1]) : undefined;
}

function retryAfterFromBindingError(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const value = error as Record<string, unknown>;
  const raw = value.retryAfterMs ?? value.retry_after_ms;
  const retryAfterMs = Number(raw);
  return Number.isFinite(retryAfterMs) && retryAfterMs > 0
    ? Math.min(3_600_000, Math.round(retryAfterMs))
    : undefined;
}

function providerCodeFromBindingError(error: unknown): string {
  const value = error && typeof error === "object"
    ? error as Record<string, unknown>
    : {};
  const cause = value.cause && typeof value.cause === "object"
    ? value.cause as Record<string, unknown>
    : {};
  const explicit = [value.code, value.errorCode, cause.code]
    .find((candidate) => typeof candidate === "string" && candidate.trim());
  if (typeof explicit === "string") {
    const normalized = explicit.toLowerCase().replace(/[^a-z0-9_.:-]+/g, "_").slice(0, 80);
    if (normalized) return normalized;
  }
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  if (/rate.?limit|too many requests/.test(message)) return "rate_limit";
  if (/quota|daily limit|request limit|usage limit/.test(message)) return "quota_or_limit";
  if (/billing|credit|payment/.test(message)) return "billing_or_credit";
  if (/auth|credential|api.?key|token/.test(message)) return "authentication";
  if (/permission|forbidden/.test(message)) return "permission";
  if (/model/.test(message) && /not found|unavailable|unsupported/.test(message))
    return "model_unavailable";
  if (/invalid|bad request|malformed/.test(message)) return "invalid_request";
  const name = error && typeof error === "object" && "name" in error
    ? String(error.name).toLowerCase().replace(/[^a-z0-9_.:-]+/g, "_").slice(0, 60)
    : "binding_error";
  return name || "binding_error";
}

export class CloudflareAiBindingAdapter implements SmartZapAiAdapter {
  readonly provider;
  readonly capabilities: ReadonlySet<AiCapability>;

  constructor(
    private readonly model: AiModelDescriptor,
    private readonly ai: CloudflareAiBinding,
    private readonly gatewayId: string,
  ) {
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

      const response = await this.ai.run(
        this.model.modelId,
        cloudflareProviderPayload(this.model, request),
        {
          signal,
          gateway: {
            id: this.gatewayId,
            skipCache: true,
            collectLog: false,
            metadata: {
              app: "smartzap",
              contract: request.contractVersion,
              provider: this.model.provider,
              profile: request.profile,
            },
          },
        },
      );

      if (request.profile === "streaming")
        return normalizeStreamingResponse({
          request,
          provider: this.provider,
          modelId: this.model.modelId,
          response,
          startedAt,
          signal,
        });

      return normalizeChatCompletion({
        request,
        provider: this.provider,
        modelId: this.model.modelId,
        response,
        durationMs: Date.now() - startedAt,
      });
    } catch (error) {
      const timedOut =
        signal.aborted ||
        (error instanceof DOMException && error.name === "AbortError");
      const status = statusFromBindingError(error);
      return normalizeProviderError({
        request,
        provider: this.provider,
        modelId: this.model.modelId,
        durationMs: Date.now() - startedAt,
        status,
        providerCode: providerCodeFromBindingError(error),
        retryAfterMs: retryAfterFromBindingError(error),
        timedOut,
        // Após o provider receber a chamada, um cancelamento não prova que ele
        // deixou de executar. O runtime não pode gastar ou responder duas vezes
        // usando fallback nesse estado.
        ambiguous: timedOut,
      });
    }
  }
}
