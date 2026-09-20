import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { decideAiHomologationRecording } from "../scripts/lib/ai-homologation-recording.mjs";
import { assessAiProviderAttempts } from "../scripts/lib/ai-provider-attempts.mjs";

const temporaryDirectories: string[] = [];

function run(overrides: Record<string, string>) {
  const reportDirectory = mkdtempSync(resolve(tmpdir(), "smartzap-ai-homologation-"));
  temporaryDirectories.push(reportDirectory);
  return spawnSync(process.execPath, [resolve("scripts/qa-ai-eval.mjs")], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...process.env,
      QA_AI_MODE: "staging",
      QA_AI_MODEL_KEY: "openai:openai/gpt-5.5",
      QA_REPORT_DIR: reportDirectory,
      ...overrides,
    },
  });
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("travas do runner de homologação", () => {
  it("exige a credencial mutável mesmo quando existe API key operacional", () => {
    const result = run({
      QA_API_KEY: "uma-api-key-operacional",
      QA_STAGING_MUTATION_API_KEY: "",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Homologação de modelo exige QA_STAGING_MUTATION_API_KEY");
  });

  it("impede promoção quando a execução usa filtro de cenários", () => {
    const result = run({
      QA_STAGING_MUTATION_API_KEY: "credencial-de-teste",
      QA_AI_RECORD_HOMOLOGATION: "true",
      QA_AI_SCENARIOS: "COM-01",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Uma execução filtrada nunca pode homologar um modelo");
  });

  it("impede chamadas pagas sem aprovação explícita de custo", () => {
    const result = run({
      QA_STAGING_MUTATION_API_KEY: "credencial-de-teste",
      QA_AI_COST_APPROVED: "",
      QA_AI_APPROVED_SPEND_USD: "10",
      QA_AI_MAX_PROVIDER_REQUESTS: "69",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("homologação paga bloqueada");
  });

  it("exige o limite exato de 69 chamadas para a matriz integral", () => {
    const result = run({
      QA_STAGING_MUTATION_API_KEY: "credencial-de-teste",
      QA_AI_COST_APPROVED: "true",
      QA_AI_APPROVED_SPEND_USD: "10",
      QA_AI_MAX_PROVIDER_REQUESTS: "70",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("limite de chamadas permissivo demais");
    expect(result.stderr).toContain("exatamente 69");
  });
});

describe("registro do resultado da matriz de homologação", () => {
  const base = {
    shouldRecord: true,
    completeMatrix: true,
    cleanupStatus: "passed",
    reportStatus: "passed",
    totalRuns: 84,
    passedRuns: 84,
    contractVersion: "smartzap-ai-contract/v1",
    modelKey: "openai:openai/gpt-5.6-sol",
    capabilities: ["TEXT_BASIC", "GROUNDING"],
    scenarios: 28,
    attemptsPerScenario: 3,
    fingerprints: {
      contract: "a".repeat(64),
      corpus: "b".repeat(64),
      promptSource: "c".repeat(64),
    },
    completedAt: "2026-08-16T12:00:00.000Z",
  } as const;

  it("promove somente uma matriz integral sem falhas", () => {
    const decision = decideAiHomologationRecording(base);
    expect(decision.status).toBe("ready");
    expect(decision.report).toMatchObject({ status: "passed", passedRuns: 84, failedRuns: 0 });
  });

  it("registra como rejeitado um modelo que concluiu a matriz com falhas", () => {
    const decision = decideAiHomologationRecording({
      ...base,
      reportStatus: "failed",
      passedRuns: 81,
    });
    expect(decision.status).toBe("ready");
    expect(decision.report).toMatchObject({ status: "failed", passedRuns: 81, failedRuns: 3 });
  });

  it("não registra execução parcial ou com cleanup falho", () => {
    expect(decideAiHomologationRecording({ ...base, completeMatrix: false }).status).toBe("blocked");
    expect(decideAiHomologationRecording({ ...base, cleanupStatus: "failed" }).status).toBe("blocked");
  });
});

describe("classificação das tentativas reais do provider", () => {
  it("aceita uma resposta determinística da política sem chamar provider", () => {
    expect(assessAiProviderAttempts([], 2, {
      resolution: "policy_fallback",
    })).toMatchObject({ classification: "local_policy_fallback", issues: [] });
  });

  it("não aceita zero tentativas sem prova explícita do fallback local", () => {
    const result = assessAiProviderAttempts([], 2);
    expect(result.classification).toBe("failed");
    expect(result.issues.join(" ")).toContain("nenhuma tentativa");
  });

  it("aceita uma segunda geração somente quando a primeira foi rejeitada pelo validador", () => {
    expect(assessAiProviderAttempts([
      { status: "success", validationError: "too_long" },
      { status: "success", validationError: null },
    ], 2)).toMatchObject({ classification: "quality_correction", issues: [] });
  });

  it("reprova indisponibilidade mascarada por retry", () => {
    const result = assessAiProviderAttempts([
      { status: "error", validationError: null },
      { status: "success", validationError: null },
    ], 2);
    expect(result.classification).toBe("failed");
    expect(result.issues.join(" ")).toContain("instabilidade do provider");
  });

  it("reprova uma segunda chamada após sucesso sem causa de qualidade", () => {
    const result = assessAiProviderAttempts([
      { status: "success", validationError: null },
      { status: "success", validationError: null },
    ], 2);
    expect(result.classification).toBe("failed");
    expect(result.issues.join(" ")).toContain("repetida sem rejeição");
  });

  it("reprova quando o teto de duas tentativas é excedido", () => {
    const result = assessAiProviderAttempts([
      { status: "success", validationError: "too_long" },
      { status: "success", validationError: "degenerate" },
      { status: "success", validationError: null },
    ], 2);
    expect(result.issues.join(" ")).toContain("3/2");
  });
});
