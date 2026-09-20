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

  it("remove o token singleton legado mesmo quando o canal materializado está pausado", async () => {
    const settings = settingsDb(env.DB);
    const suffix = crypto.randomUUID().replace(/\D/g, "").padEnd(12, "7").slice(0, 12);
    const accountId = `cron-account-${suffix}`;
    const channelId = `cron-channel-${suffix}`;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name) VALUES(?1,?2,'meta_credentials')",
      ).bind(accountId, `71${suffix}`),
      env.DB.prepare(
        "INSERT INTO whatsapp_channels(id,account_id,phone_number_id,status) VALUES(?1,?2,?3,'paused')",
      ).bind(channelId, accountId, `81${suffix}`),
    ]);
    await settings.set("whatsapp_token", "token-legado-que-deve-sair");
    try {
      await worker.scheduled(createScheduledController(), env);
      expect(await settings.get("whatsapp_token")).toBeNull();
    } finally {
      await settings.delete("whatsapp_token");
      await env.DB.prepare("DELETE FROM whatsapp_channels WHERE id=?1").bind(channelId).run();
      await env.DB.prepare("DELETE FROM whatsapp_accounts WHERE id=?1").bind(accountId).run();
    }
  });
});
