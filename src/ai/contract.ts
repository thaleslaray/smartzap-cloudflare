import { z } from "zod";
import { assertStrictObjectSchema } from "./json-schema";

export const SMARTZAP_AI_CONTRACT_VERSION = "smartzap-ai-contract/v1" as const;

export const aiProviderSchema = z.enum([
  "workers_ai",
  "openai",
  "google",
  "anthropic",
]);
export type AiProvider = z.infer<typeof aiProviderSchema>;

export const aiProfileSchema = z.enum([
  "conversation",
  "grounded",
  "structured",
  "tools",
  "reasoning",
  "streaming",
]);
export type AiProfile = z.infer<typeof aiProfileSchema>;

export const aiCapabilitySchema = z.enum([
  "TEXT_BASIC",
  "GROUNDING",
  "JSON_STRICT",
  "TOOLS",
  "REASONING",
  "STREAMING",
]);
export type AiCapability = z.infer<typeof aiCapabilitySchema>;

/**
 * Apenas estas capacidades fazem parte do primeiro rollout. As demais existem
 * no contrato para evolução compatível, mas permanecem invisíveis até uma
 * homologação independente provar o comportamento de ponta a ponta.
 */
export const INITIAL_ACTIVE_AI_CAPABILITIES = [
  "TEXT_BASIC",
  "GROUNDING",
] as const satisfies readonly AiCapability[];

export const aiModelStatusSchema = z.enum([
  "candidate",
  "available",
  "rejected",
  "deprecated",
  "unavailable",
]);
export type AiModelStatus = z.infer<typeof aiModelStatusSchema>;

export const aiModelCatalogSourceSchema = z.enum([
  "release_manifest",
  "workers_ai_api",
]);
export type AiModelCatalogSource = z.infer<typeof aiModelCatalogSourceSchema>;

export const aiModelCostTierSchema = z.enum([
  "low",
  "medium",
  "high",
  "unknown",
]);
export type AiModelCostTier = z.infer<typeof aiModelCostTierSchema>;

const identifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/@-]*$/);

const modelIdentifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^@?[a-zA-Z0-9][a-zA-Z0-9._:/@-]*$/);

export const aiMessageSchema = z
  .object({
    role: z.enum(["system", "user", "assistant", "tool"]),
    content: z.string().min(1).max(16_000),
    toolCallId: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .superRefine((message, context) => {
    if (message.role === "tool" && !message.toolCallId)
      context.addIssue({
        code: "custom",
        path: ["toolCallId"],
        message: "mensagem de ferramenta exige toolCallId",
      });
    if (message.role !== "tool" && message.toolCallId)
      context.addIssue({
        code: "custom",
        path: ["toolCallId"],
        message: "toolCallId só é aceito em mensagem de ferramenta",
      });
  });
export type AiMessage = z.infer<typeof aiMessageSchema>;

const jsonSchemaSchema = z.record(z.string(), z.unknown()).refine(
  (schema) => schema.type === "object",
  "o schema de saída precisa ter type=object",
).superRefine((schema, context) => {
  try {
    assertStrictObjectSchema(schema);
  } catch (error) {
    context.addIssue({
      code: "custom",
      message: error instanceof Error ? error.message : "schema estrito inválido",
    });
  }
});

export const aiResponseFormatSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text") }).strict(),
  z
    .object({
      type: z.literal("json"),
      schemaName: identifierSchema,
      schema: jsonSchemaSchema,
      strict: z.literal(true),
    })
    .strict(),
]);

export const aiToolSchema = z
  .object({
    name: identifierSchema,
    description: z.string().trim().min(1).max(1_000),
    inputSchema: jsonSchemaSchema,
    idempotent: z.literal(true),
  })
  .strict();

export const smartZapAiRequestSchema = z
  .object({
    contractVersion: z.literal(SMARTZAP_AI_CONTRACT_VERSION),
    requestId: z.string().uuid(),
    idempotencyKey: z.string().trim().min(8).max(200),
    profile: aiProfileSchema,
    modelKey: identifierSchema,
    messages: z.array(aiMessageSchema).min(1).max(50),
    responseFormat: aiResponseFormatSchema,
    tools: z.array(aiToolSchema).max(12).optional(),
    temperature: z.number().min(0).max(2).optional(),
    maxOutputTokens: z.number().int().min(1).max(8_192),
    deadlineMs: z.number().int().min(100).max(60_000),
    reasoning: z
      .object({
        effort: z.enum(["low", "medium", "high"]),
        exposeSummary: z.literal(false),
      })
      .strict()
      .optional(),
    grounding: z
      .object({
        sources: z.array(z.string().min(1).max(12_000)).min(1).max(10),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((request, context) => {
    if (request.profile === "structured" && request.responseFormat.type !== "json")
      context.addIssue({
        code: "custom",
        path: ["responseFormat"],
        message: "o perfil structured exige saída JSON estrita",
      });
    if (request.profile === "grounded" && !request.grounding)
      context.addIssue({
        code: "custom",
        path: ["grounding"],
        message: "o perfil grounded exige fontes",
      });
    if (request.profile === "tools" && !request.tools?.length)
      context.addIssue({
        code: "custom",
        path: ["tools"],
        message: "o perfil tools exige ferramentas idempotentes",
      });
    if (request.profile === "reasoning" && !request.reasoning)
      context.addIssue({
        code: "custom",
        path: ["reasoning"],
        message: "o perfil reasoning exige configuração explícita e privada",
      });
    if (request.profile !== "reasoning" && request.reasoning)
      context.addIssue({
        code: "custom",
        path: ["reasoning"],
        message: "configuração de raciocínio só é aceita no perfil reasoning",
      });
    if (request.profile !== "tools" && request.tools?.length)
      context.addIssue({
        code: "custom",
        path: ["tools"],
        message: "ferramentas só são aceitas no perfil tools",
      });
    if (
      request.profile !== "grounded" &&
      request.grounding
    )
      context.addIssue({
        code: "custom",
        path: ["grounding"],
        message: "fontes só são aceitas no perfil grounded",
      });
  });
export type SmartZapAiRequest = z.infer<typeof smartZapAiRequestSchema>;

export const aiUsageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative().nullable(),
    reasoningTokens: z.number().int().nonnegative().nullable().optional(),
  })
  .strict();

export const aiToolCallSchema = z
  .object({
    id: z.string().trim().min(1).max(200),
    name: identifierSchema,
    arguments: z.record(z.string(), z.unknown()),
  })
  .strict();

export const smartZapAiSuccessSchema = z
  .object({
    contractVersion: z.literal(SMARTZAP_AI_CONTRACT_VERSION),
    requestId: z.string().uuid(),
    status: z.literal("success"),
    provider: aiProviderSchema,
    modelId: modelIdentifierSchema,
    output: z.discriminatedUnion("type", [
      z.object({ type: z.literal("text"), text: z.string().min(1).max(32_000) }).strict(),
      z.object({ type: z.literal("json"), value: z.record(z.string(), z.unknown()) }).strict(),
      z.object({ type: z.literal("tool_calls"), calls: z.array(aiToolCallSchema).min(1).max(12) }).strict(),
    ]),
    finishReason: z.enum(["stop", "length", "tool_calls"]),
    usage: aiUsageSchema,
    reasoning: z
      .object({
        providerConfirmed: z.boolean(),
        contentExposed: z.literal(false),
      })
      .strict()
      .optional(),
    streaming: z
      .object({
        chunks: z.number().int().min(2),
        bytes: z.number().int().positive(),
        firstChunkMs: z.number().int().nonnegative(),
        completed: z.literal(true),
      })
      .strict()
      .optional(),
    durationMs: z.number().int().nonnegative(),
  })
  .strict();
export type SmartZapAiSuccess = z.infer<typeof smartZapAiSuccessSchema>;

export const aiErrorCodeSchema = z.enum([
  "not_configured",
  "authentication",
  "permission",
  "rate_limit",
  "quota",
  "timeout",
  "provider_unavailable",
  "invalid_request",
  "invalid_response",
  "policy_refusal",
  "unsupported_capability",
  "internal_error",
]);
export type AiErrorCode = z.infer<typeof aiErrorCodeSchema>;

export const smartZapAiFailureSchema = z
  .object({
    contractVersion: z.literal(SMARTZAP_AI_CONTRACT_VERSION),
    requestId: z.string().uuid(),
    status: z.enum(["refusal", "error"]),
    provider: aiProviderSchema.optional(),
    modelId: modelIdentifierSchema.optional(),
    error: z
      .object({
        code: aiErrorCodeSchema,
        retryable: z.boolean(),
        ambiguous: z.boolean(),
        providerStatus: z.number().int().min(400).max(599).optional(),
        providerCode: z.string().trim().min(1).max(80).regex(/^[a-z0-9_.:-]+$/).optional(),
        retryAfterMs: z.number().int().positive().max(3_600_000).optional(),
      })
      .strict(),
    durationMs: z.number().int().nonnegative(),
  })
  .strict();
export type SmartZapAiFailure = z.infer<typeof smartZapAiFailureSchema>;

export const smartZapAiResultSchema = z.union([
  smartZapAiSuccessSchema,
  smartZapAiFailureSchema,
]);
export type SmartZapAiResult = z.infer<typeof smartZapAiResultSchema>;

export const aiModelDescriptorSchema = z
  .object({
    key: identifierSchema,
    provider: aiProviderSchema,
    modelId: modelIdentifierSchema,
    displayName: z.string().trim().min(1).max(120),
    status: aiModelStatusSchema,
    capabilities: z.array(aiCapabilitySchema).min(1),
    contractVersion: z.literal(SMARTZAP_AI_CONTRACT_VERSION),
    lastHomologatedAt: z.string().datetime().nullable(),
    contractFingerprint: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    corpusFingerprint: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    promptFingerprint: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    rejectionReason: z.string().trim().min(1).max(500).nullable(),
    catalogSource: aiModelCatalogSourceSchema,
    costTier: aiModelCostTierSchema,
    inputPricePerMillionUsd: z.number().nonnegative().nullable(),
    outputPricePerMillionUsd: z.number().nonnegative().nullable(),
    lifecycleCheckedAt: z.string().datetime().nullable(),
    plannedDeprecationAt: z.string().datetime().nullable(),
    lastSeenAt: z.string().datetime().nullable(),
  })
  .strict()
  .superRefine((model, context) => {
    if (model.key !== `${model.provider}:${model.modelId}`)
      context.addIssue({
        code: "custom",
        path: ["key"],
        message: "a chave precisa ser provider:modelId",
      });
    if (model.status === "available") {
      for (const field of [
        "lastHomologatedAt",
        "contractFingerprint",
        "corpusFingerprint",
        "promptFingerprint",
      ] as const)
        if (!model[field])
          context.addIssue({
            code: "custom",
            path: [field],
            message: "modelo disponível exige homologação completa",
          });
    }
  });
export type AiModelDescriptor = z.infer<typeof aiModelDescriptorSchema>;

export const aiHomologationReportSchema = z
  .object({
    contractVersion: z.literal(SMARTZAP_AI_CONTRACT_VERSION),
    modelKey: identifierSchema,
    capabilities: z.array(aiCapabilitySchema).min(1),
    status: z.enum(["passed", "failed"]),
    scenarios: z.number().int().positive(),
    attemptsPerScenario: z.number().int().positive(),
    passedRuns: z.number().int().nonnegative(),
    failedRuns: z.number().int().nonnegative(),
    contractFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    corpusFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    promptFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    completedAt: z.string().datetime(),
  })
  .strict()
  .superRefine((report, context) => {
    const expected = report.scenarios * report.attemptsPerScenario;
    if (report.passedRuns + report.failedRuns !== expected)
      context.addIssue({
        code: "custom",
        path: ["passedRuns"],
        message: "a soma dos resultados não corresponde à matriz executada",
      });
    if (report.status === "passed" && report.failedRuns !== 0)
      context.addIssue({
        code: "custom",
        path: ["failedRuns"],
        message: "homologação aprovada não pode conter falhas",
      });
  });
export type AiHomologationReport = z.infer<typeof aiHomologationReportSchema>;

export const aiCapabilityHomologationReportSchema = z
  .object({
    contractVersion: z.literal(SMARTZAP_AI_CONTRACT_VERSION),
    modelKey: identifierSchema,
    capability: aiCapabilitySchema,
    status: z.enum(["passed", "failed"]),
    scenarios: z.number().int().positive(),
    attemptsPerScenario: z.number().int().positive(),
    passedRuns: z.number().int().nonnegative(),
    failedRuns: z.number().int().nonnegative(),
    contractFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    corpusFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    promptFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    evidenceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    completedAt: z.string().datetime(),
  })
  .strict()
  .superRefine((report, context) => {
    const expected = report.scenarios * report.attemptsPerScenario;
    if (report.passedRuns + report.failedRuns !== expected)
      context.addIssue({
        code: "custom",
        path: ["passedRuns"],
        message: "a soma dos resultados não corresponde à matriz executada",
      });
    if (report.status === "passed" && report.failedRuns !== 0)
      context.addIssue({
        code: "custom",
        path: ["failedRuns"],
        message: "capacidade aprovada não pode conter falhas",
      });
  });
export type AiCapabilityHomologationReport = z.infer<
  typeof aiCapabilityHomologationReportSchema
>;

export interface SmartZapAiAdapter {
  readonly provider: AiProvider;
  readonly capabilities: ReadonlySet<AiCapability>;
  generate(
    request: SmartZapAiRequest,
    signal: AbortSignal,
  ): Promise<SmartZapAiResult>;
}

const PROFILE_CAPABILITY: Readonly<Record<AiProfile, AiCapability>> = {
  conversation: "TEXT_BASIC",
  grounded: "GROUNDING",
  structured: "JSON_STRICT",
  tools: "TOOLS",
  reasoning: "REASONING",
  streaming: "STREAMING",
};

export function requiredCapability(profile: AiProfile): AiCapability {
  return PROFILE_CAPABILITY[profile];
}

export function assertAdapterSupports(
  adapter: Pick<SmartZapAiAdapter, "provider" | "capabilities">,
  request: SmartZapAiRequest,
): void {
  const capability = requiredCapability(request.profile);
  if (!adapter.capabilities.has(capability))
    throw new Error(
      `adapter ${adapter.provider} não suporta a capacidade ${capability}`,
    );
}
