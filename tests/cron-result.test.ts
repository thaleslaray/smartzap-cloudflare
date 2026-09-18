import { env, createScheduledController } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { settingsDb } from "../src/db/settings";

describe("resultado real da manutenção", () => {
  it("registra conclusão depois de executar a manutenção no banco local", async () => {
    await worker.scheduled(createScheduledController(), env);
    const result = JSON.parse((await settingsDb(env.DB).get("cron_last_result"))!);
    expect(result.status).toBe("succeeded");
    expect(result.failures).toEqual([]);
    expect(Date.parse(result.finishedAt)).toBeGreaterThanOrEqual(Date.parse(result.startedAt));
  });

  it("registra falha sanitizada mesmo quando uma etapa captura o erro e continua", async () => {
    const prepare = env.DB.prepare.bind(env.DB);
    const spy = vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      if (sql.includes("ai_model_catalog")) throw new Error("segredo-sintetico-nao-expor");
      return prepare(sql);
    });
    try {
      await worker.scheduled(createScheduledController(), env);
      const raw = (await settingsDb(env.DB).get("cron_last_result"))!;
      const result = JSON.parse(raw);
      expect(result.status).toBe("failed");
      expect(result.failures).toContain("Atualização dos modelos de IA");
      expect(result.finishedAt).toBeTruthy();
      expect(raw).not.toContain("segredo-sintetico-nao-expor");
    } finally {
      spy.mockRestore();
    }
  });
});
