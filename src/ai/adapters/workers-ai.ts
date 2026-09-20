import {
  assertAdapterSupports,
  type AiCapability,
  type AiModelDescriptor,
  type SmartZapAiAdapter,
  type SmartZapAiRequest,
  type SmartZapAiResult,
} from "../contract";
import { normalizeChatCompletion, normalizeProviderError } from "./normalize";

type WorkersAiBinding = {
  run(model: string, input: unknown, options?: unknown): Promise<unknown>;
};

export class WorkersAiAdapter implements SmartZapAiAdapter {
  readonly provider = "workers_ai" as const;
  readonly capabilities: ReadonlySet<AiCapability>;

  constructor(
    private readonly model: AiModelDescriptor,
    private readonly ai: WorkersAiBinding,
    private readonly gatewayId: string,
  ) {
    if (model.provider !== "workers_ai")
      throw new Error("modelo incompatível com o adapter de Workers AI");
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
      const messages = request.grounding
        ? [
            request.messages[0],
            {
              role: "system",
              content: `Use exclusivamente estas fontes delimitadas:\n<fontes>\n${request.grounding.sources.join("\n\n")}\n</fontes>`,
            },
            ...request.messages.slice(1),
          ]
        : request.messages;
      const operation = this.ai.run(
        this.model.modelId,
        {
          messages,
          max_tokens: request.maxOutputTokens,
          ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
          ...(request.responseFormat.type === "json"
            ? { response_format: { type: "json_object" } }
            : {}),
        },
        {
          gateway: {
            id: this.gatewayId,
            skipCache: true,
            collectLog: false,
            metadata: { app: "smartzap", contract: request.contractVersion },
          },
        },
      );
      const aborted = new Promise<never>((_, reject) => {
        if (signal.aborted) reject(new DOMException("Aborted", "AbortError"));
        else signal.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      });
      return normalizeChatCompletion({
        request,
        provider: this.provider,
        modelId: this.model.modelId,
        response: await Promise.race([operation, aborted]),
        durationMs: Date.now() - startedAt,
      });
    } catch (error) {
      return normalizeProviderError({
        request,
        provider: this.provider,
        modelId: this.model.modelId,
        durationMs: Date.now() - startedAt,
        timedOut: signal.aborted || (error instanceof DOMException && error.name === "AbortError"),
      });
    }
  }
}
