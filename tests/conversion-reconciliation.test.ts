import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcileMetaConversions } from "../src/cron/conversion-reconciliation";
import { conversionReconciliationDb } from "../src/db/conversion-reconciliation";
import { conversionsDb } from "../src/db/conversions";
import { capiAccountsDb } from "../src/db/capi-accounts";
import { settingsDb } from "../src/db/settings";
import { whatsappChannelsDb } from "../src/db/whatsapp-channels";

const NOW = Date.parse("2026-08-09T12:00:00Z");
const AD_ID = "120252848215610683";

function insightsResponse() {
  return Response.json({ data: [{
    account_currency: "BRL",
    campaign_id: "120252848215600683",
    campaign_name: "SmartZap — CANÁRIO CTWA",
    adset_id: "120252848215620683",
    adset_name: "CTWA controlado",
    ad_id: AD_ID,
    ad_name: "SmartZap — Criativo teste",
    date_start: "2026-08-08",
    date_stop: "2026-08-08",
    spend: "10.73",
    impressions: "179",
    reach: "160",
    clicks: "8",
    inline_link_clicks: "5",
    actions: [
      { action_type: "onsite_conversion.messaging_conversation_started_7d", value: "3" },
      { action_type: "onsite_conversion.lead", value: "1" },
    ],
  }] });
}

async function localAcceptedLead() {
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 8).replace(/\D/g, "7");
  const contactId = crypto.randomUUID();
  const conversationId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO contacts(id,phone,wa_id,status) VALUES(?1,?2,?3,'unknown')",
    ).bind(contactId, `+55119${suffix.padEnd(8, "7")}`, `wa-${crypto.randomUUID()}`),
    env.DB.prepare(
      "INSERT INTO conversations(id,contact_id,wa_id) VALUES(?1,?2,?3)",
    ).bind(conversationId, contactId, `wa-${crypto.randomUUID()}`),
  ]);
  const attribution = await conversionsDb(env.DB).upsertAttribution({
    conversationId,
    wabaId: "22222",
    phoneNumberId: "11111",
    sourceMessageId: `wamid.reconcile.${crypto.randomUUID()}`,
    ctwaClid: `clid-${crypto.randomUUID()}`,
    sourceId: AD_ID,
    sourceType: "ad",
    occurredAt: Math.floor(NOW / 1000) - 600,
  });
  const event = await conversionsDb(env.DB).createEvent({
    conversationId,
    datasetId: "555555555555555",
    createdBy: "test",
    payload: {
      requestKey: crypto.randomUUID(),
      attributionId: attribution.id,
      eventName: "LeadSubmitted",
      businessObjectType: "lead",
      businessObjectId: `lead-${crypto.randomUUID()}`,
      eventTime: Math.floor(NOW / 1000) - 300,
    },
  });
  await env.DB.prepare(
    `UPDATE conversion_outbox SET status='accepted',events_received=1,
      accepted_at=datetime('now') WHERE event_id=?1`,
  ).bind(String(event.item.id)).run();
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM conversion_ad_insights"),
    env.DB.prepare("DELETE FROM conversion_reconciliation_runs"),
  ]);
  await settingsDb(env.DB).set("capi_dataset_id", "555555555555555");
  await settingsDb(env.DB).set("whatsapp_phone_id", "11111");
  await settingsDb(env.DB).set("whatsapp_waba_id", "22222");
  const channel = await whatsappChannelsDb(env.DB).getDefault();
  if (!channel) throw new Error("canal padrão ausente");
  await capiAccountsDb(env.DB).update(channel.accountId, {
    datasetId: "555555555555555",
    adAccountId: "100000000000003",
    datasetVerifiedAt: new Date().toISOString(),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("reconciliação de conversões Meta", () => {
  it("não consulta Ads Insights para WABA sem Dataset configurado", async () => {
    const channel = await whatsappChannelsDb(env.DB).getDefault();
    if (!channel) throw new Error("canal padrão ausente");
    await capiAccountsDb(env.DB).update(channel.accountId, { datasetId: null });

    const result = await reconcileMetaConversions(env, {
      trigger: "cron",
      force: true,
      now: NOW,
      fetcher: async () => { throw new Error("não deveria consultar"); },
    });

    expect(result).toMatchObject({ status: "skipped", reason: "configuration_missing" });
  });

  it("não herda a conta de anúncios legada em uma WABA adicional", async () => {
    const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
    const accountId = `no_legacy_account_${suffix}`;
    const channelId = `no_legacy_channel_${suffix}`;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name) VALUES(?1,?2,'meta_credentials')",
      ).bind(accountId, `66${suffix}`),
      env.DB.prepare(
        "INSERT INTO whatsapp_channels(id,account_id,phone_number_id,status) VALUES(?1,?2,?3,'active')",
      ).bind(channelId, accountId, `77${suffix}`),
    ]);
    try {
      await capiAccountsDb(env.DB).update(accountId, { datasetId: `88${suffix}` });
      const result = await reconcileMetaConversions(env, {
        trigger: "cron", force: true, now: NOW, channelId,
        fetcher: async () => { throw new Error("não deveria consultar"); },
      });
      expect(result).toMatchObject({ status: "skipped", reason: "configuration_missing" });
      expect((await capiAccountsDb(env.DB).get(accountId)).adAccountId).toBeNull();
    } finally {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM whatsapp_channels WHERE id=?1").bind(channelId),
        env.DB.prepare("DELETE FROM whatsapp_accounts WHERE id=?1").bind(accountId),
      ]);
    }
  });

  it("materializa a conta de anúncios legada somente na WABA padrão", async () => {
    const channel = await whatsappChannelsDb(env.DB).getDefault();
    if (!channel) throw new Error("canal padrão ausente");
    await capiAccountsDb(env.DB).update(channel.accountId, { adAccountId: null });
    const result = await reconcileMetaConversions(env, {
      trigger: "test", force: true, now: NOW,
      fetcher: async () => insightsResponse(),
    });
    expect(result.status).toBe("succeeded");
    expect((await capiAccountsDb(env.DB).get(channel.accountId)).adAccountId)
      .toBe(String(env.META_AD_ACCOUNT_ID).replace(/^act_/, ""));
  });

  it("mantém retratos independentes por WABA mesmo no mesmo cron", async () => {
    const first = await reconcileMetaConversions(env, {
      trigger: "test", force: true, now: NOW, fetcher: async () => insightsResponse(),
    });
    const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
    const accountId = `reconcile_account_${suffix}`;
    const channelId = `reconcile_channel_${suffix}`;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name) VALUES(?1,?2,'meta_credentials')",
      ).bind(accountId, `33${suffix}`),
      env.DB.prepare(
        "INSERT INTO whatsapp_channels(id,account_id,phone_number_id,status) VALUES(?1,?2,?3,'active')",
      ).bind(channelId, accountId, `44${suffix}`),
    ]);
    try {
      await capiAccountsDb(env.DB).update(accountId, {
        datasetId: `55${suffix}`,
        adAccountId: "709497467651099",
      });
      const second = await reconcileMetaConversions(env, {
        trigger: "test", force: true, now: NOW, channelId,
        fetcher: async (input) => {
          expect(String(input)).toContain("act_709497467651099/insights");
          return insightsResponse();
        },
      });
      const defaultSummary = await conversionReconciliationDb(env.DB)
        .summary(30, "waba_22222", "22222");
      const secondSummary = await conversionReconciliationDb(env.DB)
        .summary(30, accountId, `33${suffix}`);
      expect(defaultSummary.latestSuccessfulRun?.id).toBe(first.runId);
      expect(secondSummary.latestSuccessfulRun?.id).toBe(second.runId);
      expect(second.runId).not.toBe(first.runId);
    } finally {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM whatsapp_channels WHERE id=?1").bind(channelId),
        env.DB.prepare("DELETE FROM whatsapp_accounts WHERE id=?1").bind(accountId),
      ]);
    }
  });

  it("salva a conta de anúncios somente na WABA selecionada", async () => {
    const channel = await whatsappChannelsDb(env.DB).getDefault();
    if (!channel) throw new Error("canal padrão ausente");
    const response = await SELF.fetch(
      `https://x.com/api/conversions/reconciliation/configuration?channelId=${channel.id}`,
      {
        method: "PUT",
        headers: { "x-api-key": "dev-api-key", "content-type": "application/json" },
        body: JSON.stringify({ confirm: true, adAccountId: "act_710497467651100" }),
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, adAccountId: "710497467651100" });
    expect((await capiAccountsDb(env.DB).get(channel.accountId)).adAccountId)
      .toBe("710497467651100");
  });

  it("persiste um retrato agregado e compara Ads Insights com fatos locais", async () => {
    await localAcceptedLead();
    const result = await reconcileMetaConversions(env, {
      trigger: "test",
      force: true,
      now: NOW,
      fetcher: async (input, init) => {
        expect(String(input)).not.toContain("test-token");
        expect(init?.headers).toEqual({ authorization: "Bearer test-token" });
        return insightsResponse();
      },
    });
    expect(result).toMatchObject({ status: "succeeded", rows: 1, pages: 1 });

    const summary = await conversionReconciliationDb(env.DB).summary(30, "waba_22222", "22222");
    expect(summary.providerTotals[0]).toMatchObject({
      currency: "BRL",
      spend_minor: 1073,
      conversations_started: 3,
      leads: 1,
    });
    expect(summary.localAttributions).toContainEqual(expect.objectContaining({
      ad_id: AD_ID,
      conversations: 1,
    }));
    expect(summary.localEvents).toContainEqual(expect.objectContaining({
      ad_id: AD_ID,
      event_name: "LeadSubmitted",
      accepted: 1,
    }));
    const persisted = await env.DB.prepare(
      `SELECT r.ad_account_id,r.dataset_id,i.action_types_json
       FROM conversion_reconciliation_runs r
       JOIN conversion_ad_insights i ON i.run_id=r.id
       WHERE r.id=?1`,
    ).bind(result.runId).first();
    expect(JSON.stringify(persisted)).not.toContain("test-token");
    expect(JSON.stringify(persisted)).not.toContain("clid-");

    const response = await SELF.fetch("https://x.com/api/conversions/reconciliation?days=30", {
      headers: { "x-api-key": "dev-api-key" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      state: "healthy",
      datasetQuality: { status: "not_applicable" },
      totals: [{ spendMinor: 1073, conversationsStarted: 3, leads: 1, costPerLeadMinor: 1073 }],
      ads: [{
        adId: AD_ID,
        smartZap: { conversations: 1, acceptedLeads: 1 },
      }],
    });
  });

  it("preserva o último retrato válido quando a Meta falha e respeita o throttle", async () => {
    const success = await reconcileMetaConversions(env, {
      trigger: "test",
      force: true,
      now: NOW,
      fetcher: async () => insightsResponse(),
    });
    expect(success.status).toBe("succeeded");

    const throttled = await reconcileMetaConversions(env, {
      trigger: "cron",
      now: NOW + 60 * 60 * 1000,
      fetcher: async () => { throw new Error("não deveria consultar"); },
    });
    expect(throttled).toMatchObject({ status: "skipped", reason: "throttled" });

    const failed = await reconcileMetaConversions(env, {
      trigger: "test",
      force: true,
      now: NOW + 2 * 60 * 60 * 1000,
      fetcher: async () => Response.json({
        error: { code: 613, message: "Rate limit" },
      }, { status: 429 }),
    });
    expect(failed).toMatchObject({ status: "failed", retryable: true });

    const summary = await conversionReconciliationDb(env.DB).summary(30, "waba_22222", "22222");
    expect(summary.latestRun?.status).toBe("failed");
    expect(summary.latestSuccessfulRun?.id).toBe(success.runId);
    expect(summary.providerTotals[0]).toMatchObject({ spend_minor: 1073 });
  });

  it("oferece sincronização manual autenticada e confirmada", async () => {
    vi.stubGlobal("fetch", async () => insightsResponse());
    const missingConfirmation = await SELF.fetch(
      "https://x.com/api/conversions/reconciliation/sync",
      {
        method: "POST",
        headers: { "x-api-key": "dev-api-key", "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    expect(missingConfirmation.status).toBe(400);

    const response = await SELF.fetch("https://x.com/api/conversions/reconciliation/sync", {
      method: "POST",
      headers: { "x-api-key": "dev-api-key", "content-type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      status: "succeeded",
      rows: 1,
      pages: 1,
    });
  });
});
