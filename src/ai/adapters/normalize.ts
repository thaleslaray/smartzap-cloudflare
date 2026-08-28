import {
  SMARTZAP_AI_CONTRACT_VERSION,
  type AiProvider,
  type SmartZapAiFailure,
  type SmartZapAiRequest,
  type SmartZapAiResult,
} from "../contract";
import { validateJsonSchema } from "../json-schema";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

export function normalizeProviderError(input: {
  request: SmartZapAiRequest;
  provider?: AiProvider;
  modelId?: string;
  durationMs: number;
  status?: number;
  providerCode?: string;
  timedOut?: boolean;
  retryAfterMs?: number;
  ambiguous?: boolean;
}): SmartZapAiFailure {
  let code: SmartZapAiFailure["error"]["code"] = "provider_unavailable";
  let retryable = true;
  if (input.timedOut) code = "timeout";
  else if (input.status === 400 || input.status === 422) {
    code = "invalid_request";
    retryable = false;
  } else if (input.status === 401) {
    code = "authentication";
    retryable = false;
  } else if (input.status === 402) {
    code = "quota";
    retryable = false;
  } else if (input.status === 403) {
    code = "permission";
    retryable = false;
  } else if (input.status === 429) code = "rate_limit";
  else if (input.status && input.status >= 400 && input.status < 500) {
    code = "invalid_request";
    retryable = false;
  }
  return {
    contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
    requestId: input.request.requestId,
    status: "error",
    provider: input.provider,
    modelId: input.modelId,
    error: {
      code,
      retryable,
      ambiguous: input.ambiguous ?? false,
      ...(input.status ? { providerStatus: input.status } : {}),
      ...(input.providerCode ? { providerCode: input.providerCode } : {}),
      ...(input.retryAfterMs ? { retryAfterMs: input.retryAfterMs } : {}),
    },
    durationMs: Math.max(0, Math.round(input.durationMs)),
  };
}

export function normalizeChatCompletion(input: {
  request: SmartZapAiRequest;
  provider: AiProvider;
  modelId: string;
  response: unknown;
  durationMs: number;
}): SmartZapAiResult {
  const envelope = record(input.response);
  const payload = record(envelope?.result) ?? envelope;
  const choices = payload?.choices;
  const choice = Array.isArray(choices) ? record(choices[0]) : null;
  const message = record(choice?.message);
  const candidates = payload?.candidates;
  const candidate = Array.isArray(candidates) ? record(candidates[0]) : null;
  const candidateContent = record(candidate?.content);
  const candidateParts = Array.isArray(candidateContent?.parts)
    ? candidateContent.parts
    : [];
  const anthropicContent = Array.isArray(payload?.content) ? payload.content : [];
  const responseOutput = Array.isArray(payload?.output) ? payload.output : [];
  const hasNativeReasoningItem = responseOutput.some((raw) =>
    record(raw)?.type === "reasoning"
  );
  const outputText = responseOutput.flatMap((raw) => {
    const item = record(raw);
    const content = Array.isArray(item?.content) ? item.content : [];
    return content.flatMap((rawContent) => {
      const part = record(rawContent);
      return typeof part?.text === "string" ? [part.text] : [];
    });
  }).join("");
  const finish = String(
    choice?.finish_reason
      ?? choice?.finishReason
      ?? candidate?.finishReason
      ?? payload?.stop_reason
      ?? payload?.status
      ?? "stop",
  );
  const usage = record(payload?.usage)
    ?? record(payload?.usageMetadata)
    ?? record(envelope?.usage);
  const inputTokens = nonNegativeInteger(
    usage?.prompt_tokens
      ?? usage?.input_tokens
      ?? usage?.promptTokenCount
      ?? usage?.prompt_token_count,
  );
  const outputTokens = nonNegativeInteger(
    usage?.completion_tokens
      ?? usage?.output_tokens
      ?? usage?.candidatesTokenCount
      ?? usage?.candidates_token_count,
  );
  const outputTokenDetails = record(usage?.output_tokens_details)
    ?? record(usage?.completion_tokens_details);
  const reasoningTokens = nonNegativeInteger(
    outputTokenDetails?.reasoning_tokens
      ?? usage?.thoughtsTokenCount
      ?? usage?.thoughts_token_count
      ?? usage?.reasoning_tokens,
  );

  const requestedTool = (name: string) => input.request.tools?.find((tool) => tool.name === name);
  const validateToolCall = (name: string, args: unknown) => {
    const tool = requestedTool(name);
    if (!tool || !record(args)) throw new Error("unknown or invalid tool call");
    if (!validateJsonSchema(tool.inputSchema, args).ok)
      throw new Error("tool arguments failed local schema validation");
    return { tool, args: args as Record<string, unknown> };
  };

  const openAiOutputCalls = responseOutput.flatMap((raw) => {
    const item = record(raw);
    return item?.type === "function_call" ? [item] : [];
  });
  const anthropicCalls = anthropicContent.flatMap((raw) => {
    const item = record(raw);
    return item?.type === "tool_use" ? [item] : [];
  });
  const geminiCalls = candidateParts.flatMap((raw) => {
    const item = record(raw);
    const call = record(item?.functionCall);
    return call
      ? [{ ...call, thoughtSignature: item?.thoughtSignature } as Record<string, unknown>]
      : [];
  });
  const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
  if (toolCalls.length || openAiOutputCalls.length || anthropicCalls.length || geminiCalls.length) {
    try {
      const chatCalls = toolCalls.map((raw) => {
        const call = record(raw);
        const fn = record(call?.function);
        const args = typeof fn?.arguments === "string"
          ? JSON.parse(fn.arguments)
          : fn?.arguments;
        if (!call?.id || !fn?.name || !record(args)) throw new Error("invalid tool call");
        const valid = validateToolCall(String(fn.name), args);
        return { id: String(call.id), name: valid.tool.name, arguments: valid.args };
      });
      const responseCalls = openAiOutputCalls.map((call) => {
        const args = typeof call.arguments === "string" ? JSON.parse(call.arguments) : call.arguments;
        const valid = validateToolCall(String(call.name ?? ""), args);
        return {
          id: String(call.call_id ?? call.id ?? crypto.randomUUID()),
          name: valid.tool.name,
          arguments: valid.args,
        };
      });
      const claudeCalls = anthropicCalls.map((call) => {
        const valid = validateToolCall(String(call.name ?? ""), call.input);
        return {
          id: String(call.id ?? crypto.randomUUID()),
          name: valid.tool.name,
          arguments: valid.args,
        };
      });
      const googleCalls = geminiCalls.map((call) => {
        const valid = validateToolCall(String(call.name ?? ""), call.args);
        return {
          id: String(call.id ?? crypto.randomUUID()),
          name: valid.tool.name,
          arguments: valid.args,
        };
      });
      const calls = [...chatCalls, ...responseCalls, ...claudeCalls, ...googleCalls];
      return {
        contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
        requestId: input.request.requestId,
        status: "success",
        provider: input.provider,
        modelId: input.modelId,
        output: { type: "tool_calls", calls },
        finishReason: "tool_calls",
        usage: {
          inputTokens,
          outputTokens,
          ...(reasoningTokens === null ? {} : { reasoningTokens }),
        },
        durationMs: Math.max(0, Math.round(input.durationMs)),
      };
    } catch {
      return normalizeProviderError({
        request: input.request,
        provider: input.provider,
        modelId: input.modelId,
        durationMs: input.durationMs,
        status: 422,
      });
    }
  }

  const nativeText = [
    ...anthropicContent.flatMap((raw) => {
      const part = record(raw);
      return typeof part?.text === "string" ? [part.text] : [];
    }),
    ...candidateParts.flatMap((raw) => {
      const part = record(raw);
      return typeof part?.text === "string" ? [part.text] : [];
    }),
  ].join("");
  const rawContent = message?.content
    ?? payload?.output_text
    ?? payload?.response
    ?? outputText
    ?? nativeText;
  const text = typeof rawContent === "string" && rawContent.trim()
    ? rawContent.trim()
    : nativeText.trim();
  if (!text)
    return {
      ...normalizeProviderError({
        request: input.request,
        provider: input.provider,
        modelId: input.modelId,
        durationMs: input.durationMs,
        status: 422,
      }),
      error: { code: "invalid_response", retryable: true, ambiguous: false },
    };

  let output: Extract<SmartZapAiResult, { status: "success" }>["output"];
  if (input.request.responseFormat.type === "json") {
    try {
      const parsed = JSON.parse(text);
      if (!record(parsed)) throw new Error("not an object");
      if (!validateJsonSchema(input.request.responseFormat.schema, parsed).ok)
        throw new Error("schema mismatch");
      output = { type: "json", value: parsed as Record<string, unknown> };
    } catch {
      return {
        ...normalizeProviderError({
          request: input.request,
          provider: input.provider,
          modelId: input.modelId,
          durationMs: input.durationMs,
          status: 422,
        }),
        error: { code: "invalid_response", retryable: true, ambiguous: false },
      };
    }
  } else output = { type: "text", text };

  const anthropicThinking = anthropicContent.some((raw) => record(raw)?.type === "thinking");
  const geminiThinking = candidateParts.some((raw) => {
    const part = record(raw);
    return Boolean(part?.thoughtSignature) || part?.thought === true;
  });
  const providerConfirmedReasoning = hasNativeReasoningItem
    || (reasoningTokens ?? 0) > 0
    || anthropicThinking
    || geminiThinking;

  return {
    contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
    requestId: input.request.requestId,
    status: "success",
    provider: input.provider,
    modelId: input.modelId,
    output,
    finishReason: ["length", "max_tokens", "MAX_TOKENS", "incomplete"].includes(finish)
      ? "length"
      : "stop",
    usage: {
      inputTokens,
      outputTokens,
      ...(reasoningTokens === null ? {} : { reasoningTokens }),
    },
    ...(input.request.profile === "reasoning"
      ? {
          reasoning: {
            providerConfirmed: providerConfirmedReasoning,
            contentExposed: false as const,
          },
        }
      : {}),
    durationMs: Math.max(0, Math.round(input.durationMs)),
  };
}

function streamFrom(value: unknown): ReadableStream<Uint8Array> | null {
  if (value instanceof ReadableStream) return value as ReadableStream<Uint8Array>;
  const body = record(value)?.body;
  return body instanceof ReadableStream ? body as ReadableStream<Uint8Array> : null;
}

function textDelta(event: Record<string, unknown>): string {
  if (event.type === "response.output_text.delta" && typeof event.delta === "string")
    return event.delta;
  if (event.type === "content_block_delta") {
    const delta = record(event.delta);
    return delta?.type === "text_delta" && typeof delta.text === "string" ? delta.text : "";
  }
  const choices = Array.isArray(event.choices) ? event.choices : [];
  const first = record(choices[0]);
  const delta = record(first?.delta);
  if (typeof delta?.content === "string") return delta.content;
  const candidates = Array.isArray(event.candidates) ? event.candidates : [];
  const candidate = record(candidates[0]);
  const content = record(candidate?.content);
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  return parts.flatMap((raw) => {
    const part = record(raw);
    return typeof part?.text === "string" && part.thought !== true ? [part.text] : [];
  }).join("");
}

function streamCompleted(event: Record<string, unknown>): boolean {
  return [
    "response.completed",
    "message_stop",
    "interaction.completed",
  ].includes(String(event.type ?? event.event_type ?? ""))
    || (Array.isArray(event.candidates)
      && event.candidates.some((raw) => Boolean(record(raw)?.finishReason)));
}

/**
 * Converte apenas streams incrementais reais. Uma resposta agregada não é
 * promovida a STREAMING, ainda que o provider aceite `stream=true`.
 */
export async function normalizeStreamingResponse(input: {
  request: SmartZapAiRequest;
  provider: AiProvider;
  modelId: string;
  response: unknown;
  startedAt: number;
  signal: AbortSignal;
}): Promise<SmartZapAiResult> {
  const stream = streamFrom(input.response);
  if (!stream)
    return {
      ...normalizeProviderError({
        request: input.request,
        provider: input.provider,
        modelId: input.modelId,
        durationMs: Date.now() - input.startedAt,
        status: 422,
      }),
      error: { code: "unsupported_capability", retryable: false, ambiguous: false },
    };

  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let output = "";
  let chunks = 0;
  let bytes = 0;
  let firstChunkMs: number | null = null;
  let completed = false;
  let inputTokens: number | null = null;
  let outputTokens: number | null = null;
  let reasoningTokens: number | null = null;

  const consumeJson = (raw: string) => {
    const normalized = raw.replace(/\r\n/g, "\n").trim();
    const dataLines = normalized
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart());
    const trimmed = (dataLines.length ? dataLines.join("\n") : normalized).trim();
    if (!trimmed) return;
    if (trimmed === "[DONE]") {
      completed = true;
      return;
    }
    let event: Record<string, unknown>;
    try {
      event = record(JSON.parse(trimmed)) ?? {};
    } catch {
      return;
    }
    const delta = textDelta(event);
    if (delta) {
      chunks += 1;
      bytes += new TextEncoder().encode(delta).byteLength;
      firstChunkMs ??= Date.now() - input.startedAt;
      output += delta;
    }
    completed ||= streamCompleted(event);
    const usage = record(event.usage)
      ?? record(record(event.response)?.usage)
      ?? record(record(event.message)?.usage)
      ?? record(Array.isArray(event.candidates) ? record(event)?.usageMetadata : null);
    if (usage) {
      inputTokens ??= nonNegativeInteger(
        usage.input_tokens ?? usage.prompt_tokens ?? usage.promptTokenCount,
      );
      outputTokens = nonNegativeInteger(
        usage.output_tokens ?? usage.completion_tokens ?? usage.candidatesTokenCount,
      ) ?? outputTokens;
      const details = record(usage.output_tokens_details);
      reasoningTokens = nonNegativeInteger(
        details?.reasoning_tokens ?? usage.thoughtsTokenCount ?? usage.reasoning_tokens,
      ) ?? reasoningTokens;
    }
  };

  try {
    while (true) {
      if (input.signal.aborted) throw new DOMException("aborted", "AbortError");
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n|\r?\n(?=\s*(?:data:\s*)?\{)/);
      buffer = frames.pop() ?? "";
      frames.forEach(consumeJson);
    }
    buffer += decoder.decode();
    if (buffer.trim()) consumeJson(buffer);
  } catch {
    return {
      ...normalizeProviderError({
        request: input.request,
        provider: input.provider,
        modelId: input.modelId,
        durationMs: Date.now() - input.startedAt,
        timedOut: input.signal.aborted,
        ambiguous: chunks > 0,
      }),
      error: {
        code: input.signal.aborted ? "timeout" : "provider_unavailable",
        retryable: false,
        ambiguous: chunks > 0,
      },
    };
  } finally {
    reader.releaseLock();
  }

  if (!completed || chunks < 2 || !output.trim())
    return {
      ...normalizeProviderError({
        request: input.request,
        provider: input.provider,
        modelId: input.modelId,
        durationMs: Date.now() - input.startedAt,
        status: 422,
        ambiguous: chunks > 0,
      }),
      error: {
        code: "invalid_response",
        retryable: false,
        ambiguous: chunks > 0,
      },
    };

  return {
    contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
    requestId: input.request.requestId,
    status: "success",
    provider: input.provider,
    modelId: input.modelId,
    output: { type: "text", text: output.trim() },
    finishReason: "stop",
    usage: {
      inputTokens,
      outputTokens,
      ...(reasoningTokens === null ? {} : { reasoningTokens }),
    },
    streaming: {
      chunks,
      bytes,
      firstChunkMs: Math.max(0, firstChunkMs ?? 0),
      completed: true,
    },
    durationMs: Math.max(0, Date.now() - input.startedAt),
  };
}
