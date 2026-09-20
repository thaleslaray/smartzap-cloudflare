import { describe, expect, it } from "vitest";
import {
  resolveMetaCanaryGuard,
} from "../scripts/lib/meta-canary-guard.mjs";

describe("guardrails do canário Meta", () => {
  it("mantém duas rodadas por padrão e aceita teto explícito de dez", () => {
    expect(resolveMetaCanaryGuard({ QA_META_ALLOW_OUTSIDE_WINDOW: "0" })).toEqual({ maxRunsPerDay: 2 });
    expect(resolveMetaCanaryGuard({})).toEqual({
      maxRunsPerDay: 2,
    });
    expect(resolveMetaCanaryGuard({ QA_META_MAX_RUNS_PER_DAY: "10" })).toEqual({
      maxRunsPerDay: 10,
    });
  });

  it("rejeita teto acima de dez", () => {
    expect(() =>
      resolveMetaCanaryGuard({ QA_META_MAX_RUNS_PER_DAY: "11" }),
    ).toThrow(/entre 1 e 10/);
  });

});
