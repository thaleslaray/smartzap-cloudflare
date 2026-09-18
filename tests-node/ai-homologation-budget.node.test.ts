import { describe, expect, it } from "vitest";
import {
  assertAiHomologationApproval,
  calculateAiHomologationBudget,
} from "../scripts/lib/ai-homologation-budget.mjs";

const dataset = {
  attempts: 3,
  scenarios: [
    ...Array.from({ length: 23 }, () => ({ kind: "llm" })),
    { kind: "policy" },
    { kind: "policy" },
    { kind: "global_toggle" },
    { kind: "inactive_agent" },
    { kind: "provider_failure_contract" },
  ],
};

describe("orçamento da homologação multi-provider", () => {
  it("conta 69 chamadas por modelo e 276 nos quatro modelos", () => {
    const plan = calculateAiHomologationBudget(dataset, ["a", "b", "c", "d"]);
    expect(plan).toMatchObject({
      totalSessions: 336,
      providerScenariosPerModel: 23,
      localScenariosPerModel: 5,
      providerRequestsPerModel: 69,
      providerRequests: 276,
      maximumProviderAttempts: 552,
    });
  });

  it("bloqueia teto financeiro maior que US$ 10", () => {
    const plan = calculateAiHomologationBudget(dataset, ["a"]);
    expect(() => assertAiHomologationApproval(plan, {
      QA_AI_COST_APPROVED: "true",
      QA_AI_APPROVED_SPEND_USD: "10.01",
      QA_AI_MAX_PROVIDER_REQUESTS: "69",
    })).toThrow("teto rígido de US$ 10.00");
  });
});
