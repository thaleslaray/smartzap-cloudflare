import {
  requiredCapability,
  smartZapAiRequestSchema,
  type AiModelDescriptor,
  type SmartZapAiAdapter,
  type SmartZapAiRequest,
  type SmartZapAiResult,
} from "./contract";

export type AiRuntimeInput = {
  request: SmartZapAiRequest;
  primary: AiModelDescriptor;
  fallback: AiModelDescriptor | null;
  adapterFor(model: AiModelDescriptor): SmartZapAiAdapter;
};

function canFallback(
  result: SmartZapAiResult,
  fallback: AiModelDescriptor | null,
  request: SmartZapAiRequest,
) {
  return result.status === "error"
    && result.error.retryable
    && !result.error.ambiguous
    && fallback?.status === "available"
    && fallback.capabilities.includes(requiredCapability(request.profile));
}

async function attempt(
  request: SmartZapAiRequest,
  model: AiModelDescriptor,
  adapter: SmartZapAiAdapter,
  remainingMs: number,
): Promise<SmartZapAiResult> {
  if (model.status !== "available")
    throw new Error("somente modelos homologados podem executar");
  if (!model.capabilities.includes(requiredCapability(request.profile)))
    throw new Error("modelo não suporta a capacidade solicitada");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1, remainingMs));
  try {
    return await adapter.generate(
      smartZapAiRequestSchema.parse({ ...request, modelKey: model.key }),
      controller.signal,
    );
  } finally {
    clearTimeout(timeout);
  }
}

export async function executeAiRuntime(input: AiRuntimeInput): Promise<SmartZapAiResult> {
  const request = smartZapAiRequestSchema.parse(input.request);
  if (request.modelKey !== input.primary.key)
    throw new Error("requisição não aponta para o modelo principal selecionado");
  const deadlineAt = Date.now() + request.deadlineMs;
  const first = await attempt(
    request,
    input.primary,
    input.adapterFor(input.primary),
    request.deadlineMs,
  );
  if (!canFallback(first, input.fallback, request)) return first;
  const remaining = deadlineAt - Date.now();
  if (!input.fallback || remaining <= 0) return first;
  return attempt(
    request,
    input.fallback,
    input.adapterFor(input.fallback),
    remaining,
  );
}
