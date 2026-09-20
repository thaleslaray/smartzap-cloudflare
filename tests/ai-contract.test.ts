import { describe, expect, it } from "vitest";
import {
  INITIAL_ACTIVE_AI_CAPABILITIES,
  SMARTZAP_AI_CONTRACT_VERSION,
  aiHomologationReportSchema,
  aiModelDescriptorSchema,
  assertAdapterSupports,
  smartZapAiRequestSchema,
  smartZapAiResultSchema,
  type SmartZapAiAdapter,
} from "../src/ai/contract";
import {
  AI_RELEASE_HOMOLOGATION,
  assertHomologationMatchesRelease,
} from "../src/ai/release-contract";

const request = {
  contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
  requestId: "11111111-1111-4111-8111-111111111111",
  idempotencyKey: "message:wamid.123",
  profile: "conversation" as const,
  modelKey: "workers_ai:@cf/openai/gpt-oss-20b",
  messages: [{ role: "user" as const, content: "Qual é o horário?" }],
  responseFormat: { type: "text" as const },
  maxOutputTokens: 256,
  deadlineMs: 30_000,
};

describe("smartzap-ai-contract/v1", () => {
  it("aceita a requisição básica do modelo de referência", () => {
    expect(smartZapAiRequestSchema.parse(request)).toEqual(request);
    expect(INITIAL_ACTIVE_AI_CAPABILITIES).toEqual([
      "TEXT_BASIC",
      "GROUNDING",
    ]);
  });

  it("impede downgrade silencioso de saída estruturada", () => {
    const parsed = smartZapAiRequestSchema.safeParse({
      ...request,
      profile: "structured",
      responseFormat: { type: "text" },
    });
    expect(parsed.success).toBe(false);
  });

  it("exige fontes no perfil grounded", () => {
    expect(smartZapAiRequestSchema.safeParse({
      ...request,
      profile: "grounded",
    }).success).toBe(false);
    expect(smartZapAiRequestSchema.safeParse({
      ...request,
      profile: "grounded",
      grounding: { sources: ["Atendimento de 9h às 18h."] },
    }).success).toBe(true);
  });

  it("aceita ferramentas somente se forem declaradas idempotentes", () => {
    const toolRequest = {
      ...request,
      profile: "tools",
      tools: [{
        name: "registrar_lead",
        description: "Registra um lead uma única vez.",
        inputSchema: {
          type: "object",
          properties: {},
          required: [],
          additionalProperties: false,
        },
        idempotent: true,
      }],
    } as const;
    expect(smartZapAiRequestSchema.safeParse(toolRequest).success).toBe(true);
    expect(smartZapAiRequestSchema.safeParse({
      ...toolRequest,
      tools: [{ ...toolRequest.tools[0], idempotent: false }],
    }).success).toBe(false);
  });

  it("rejeita resultado com payload operacional fora do contrato", () => {
    expect(smartZapAiResultSchema.safeParse({
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      requestId: request.requestId,
      status: "success",
      provider: "workers_ai",
      modelId: "@cf/openai/gpt-oss-20b",
      output: { type: "text", text: "Atendemos das 9h às 18h." },
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 8 },
      durationMs: 200,
      rawProviderPayload: { secret: "não pode passar" },
    }).success).toBe(false);
  });

  it("modelo disponível exige fingerprints da homologação", () => {
    const base = {
      key: "openai:gpt-example",
      provider: "openai",
      modelId: "gpt-example",
      displayName: "GPT Example",
      capabilities: ["TEXT_BASIC"],
      catalogSource: "release_manifest",
      costTier: "unknown",
      inputPricePerMillionUsd: null,
      outputPricePerMillionUsd: null,
      lifecycleCheckedAt: "2026-08-15T12:00:00.000Z",
      plannedDeprecationAt: null,
      lastSeenAt: "2026-08-15T12:00:00.000Z",
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      lastHomologatedAt: null,
      contractFingerprint: null,
      corpusFingerprint: null,
      promptFingerprint: null,
      rejectionReason: null,
    };
    expect(aiModelDescriptorSchema.safeParse({
      ...base,
      status: "candidate",
    }).success).toBe(true);
    expect(aiModelDescriptorSchema.safeParse({
      ...base,
      status: "available",
    }).success).toBe(false);
  });

  it("adapter precisa declarar a capacidade solicitada", () => {
    const adapter = {
      provider: "workers_ai",
      capabilities: new Set(["TEXT_BASIC"]),
    } as Pick<SmartZapAiAdapter, "provider" | "capabilities">;
    expect(() => assertAdapterSupports(adapter, request)).not.toThrow();
    expect(() => assertAdapterSupports(adapter, {
      ...request,
      profile: "structured",
      responseFormat: {
        type: "json",
        schemaName: "resposta",
        schema: { type: "object", properties: {} },
        strict: true,
      },
    })).toThrow(/JSON_STRICT/);
  });

  it("não aprova homologação com execução faltando ou falha", () => {
    const report = {
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      modelKey: "workers_ai:@cf/openai/gpt-oss-20b",
      capabilities: ["TEXT_BASIC", "GROUNDING"],
      status: "passed",
      scenarios: 28,
      attemptsPerScenario: 3,
      passedRuns: 83,
      failedRuns: 1,
      contractFingerprint: "a".repeat(64),
      corpusFingerprint: "b".repeat(64),
      promptFingerprint: "c".repeat(64),
      completedAt: "2026-08-15T12:00:00.000Z",
    };
    expect(aiHomologationReportSchema.safeParse(report).success).toBe(false);
    expect(aiHomologationReportSchema.safeParse({
      ...report,
      passedRuns: 84,
      failedRuns: 0,
    }).success).toBe(true);
  });

  it("amarra promoção à matriz, fingerprints e capacidades da release", () => {
    const valid = aiHomologationReportSchema.parse({
      contractVersion: SMARTZAP_AI_CONTRACT_VERSION,
      modelKey: "workers_ai:@cf/openai/gpt-oss-20b",
      capabilities: ["TEXT_BASIC", "GROUNDING"],
      status: "passed",
      scenarios: AI_RELEASE_HOMOLOGATION.scenarios,
      attemptsPerScenario: AI_RELEASE_HOMOLOGATION.attemptsPerScenario,
      passedRuns: 84,
      failedRuns: 0,
      contractFingerprint: AI_RELEASE_HOMOLOGATION.fingerprints.contract,
      corpusFingerprint: AI_RELEASE_HOMOLOGATION.fingerprints.corpus,
      promptFingerprint: AI_RELEASE_HOMOLOGATION.fingerprints.prompt,
      completedAt: "2026-08-15T12:00:00.000Z",
    });
    expect(() => assertHomologationMatchesRelease(valid)).not.toThrow();
    expect(() => assertHomologationMatchesRelease({
      ...valid,
      capabilities: ["JSON_STRICT"],
    })).toThrow("capacidade sem matriz");
  });
});
