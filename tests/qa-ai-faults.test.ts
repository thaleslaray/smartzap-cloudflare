import { SELF, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { selectedAiExecution } from "../src/ai/selected-binding";
import {
  activeQaAiFault,
  allowsQaAiFault,
  clearQaAiFault,
  QA_AI_FAULT_SETTING,
  setQaAiFault,
} from "../src/qa/ai-faults";

describe("falhas controladas de IA", () => {
  const headers = {
    "x-qa-mutation-key": "dev-mutation-key",
    "content-type": "application/json",
  };

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM settings WHERE key=?1")
      .bind(QA_AI_FAULT_SETTING).run();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await env.DB.prepare("DELETE FROM settings WHERE key=?1")
      .bind(QA_AI_FAULT_SETTING).run();
  });

  it("só existe em staging e teste", () => {
    expect(allowsQaAiFault("test")).toBe(true);
    expect(allowsQaAiFault("staging")).toBe(true);
    expect(allowsQaAiFault("preview")).toBe(false);
    expect(allowsQaAiFault("production")).toBe(false);
  });

  it("aplica TTL, expira e limpa sem alterar segredos", async () => {
    const fault = await setQaAiFault(env, "openai_quota_exhausted", 30);
    expect(fault.kind).toBe("openai_quota_exhausted");
    expect((await activeQaAiFault(env))?.kind).toBe("openai_quota_exhausted");
    await env.DB.prepare("UPDATE settings SET value=?2 WHERE key=?1")
      .bind(QA_AI_FAULT_SETTING, JSON.stringify({
        ...fault,
        expiresAt: "2000-01-01T00:00:00.000Z",
      })).run();
    expect(await activeQaAiFault(env)).toBeNull();
    await setQaAiFault(env, "ai_search_unavailable", 60);
    await clearQaAiFault(env);
    expect(await activeQaAiFault(env)).toBeNull();
  });

  it("endpoint exige a chave mutável e permite set/get/clear", async () => {
    const hidden = await SELF.fetch("https://x.com/api/qa/ai-fault", {
      headers: { "x-api-key": "dev-api-key" },
    });
    expect(hidden.status).toBe(404);

    const set = await SELF.fetch("https://x.com/api/qa/ai-fault", {
      method: "PUT",
      headers,
      body: JSON.stringify({ kind: "openai_invalid_key", ttlSeconds: 60 }),
    });
    expect(set.status).toBe(200);
    expect((await set.json() as { fault: { kind: string } }).fault.kind)
      .toBe("openai_invalid_key");

    const get = await SELF.fetch("https://x.com/api/qa/ai-fault", { headers });
    expect(get.status).toBe(200);
    expect((await get.json() as { fault: { kind: string } }).fault.kind)
      .toBe("openai_invalid_key");

    const cleared = await SELF.fetch("https://x.com/api/qa/ai-fault", {
      method: "DELETE",
      headers,
    });
    expect(cleared.status).toBe(204);
    expect(await activeQaAiFault(env)).toBeNull();
  });

  it("propaga cota esgotada como falha terminal sem chamar o provider", async () => {
    await setQaAiFault(env, "openai_quota_exhausted", 60);
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const execution = await selectedAiExecution(env);
    await expect(execution.ai.run("", {
      messages: [{ role: "user", content: "Teste controlado de cota" }],
    })).rejects.toMatchObject({
      name: "AiDraftError",
      code: "provider_error",
      retryable: false,
      operationalFailure: "quota",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ["openai_rate_limited", "rate_limit", true],
    ["openai_timeout", "timeout", false],
    ["openai_provider_unavailable", "provider_unavailable", true],
  ] as const)(
    "propaga %s como %s sem chamar o provider",
    async (fault, operationalFailure, retryable) => {
      await setQaAiFault(env, fault, 60);
      const fetcher = vi.fn();
      vi.stubGlobal("fetch", fetcher);
      const execution = await selectedAiExecution(env);
      await expect(execution.ai.run("", {
        messages: [{ role: "user", content: `Teste controlado de ${fault}` }],
      })).rejects.toMatchObject({
        name: "AiDraftError",
        code: "provider_error",
        retryable,
        operationalFailure,
      });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it("substitui a chave somente na chamada controlada e não revela seu valor", async () => {
    await setQaAiFault(env, "openai_invalid_key", 60);
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("authorization"))
        .toBe(["Bearer", ["sk", "qa-invalid-key-never-stored-or-logged"].join("-")].join(" "));
      return new Response("credencial recusada", { status: 401 });
    });
    vi.stubGlobal("fetch", fetcher);
    const execution = await selectedAiExecution({
      ...env,
      ENVIRONMENT: "staging",
    } as unknown as Env);
    let caught: unknown;
    try {
      await execution.ai.run("", {
        messages: [{ role: "user", content: "Teste controlado de autenticação" }],
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      name: "AiDraftError",
      code: "provider_error",
      retryable: false,
      operationalFailure: "authentication",
    });
    expect(JSON.stringify(caught)).not.toContain(["sk", "qa-invalid"].join("-"));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
