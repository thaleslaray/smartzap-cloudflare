import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { pricingDb } from "../src/db/pricing";
import { checkUpcomingRateCard, nextQuarterStart, reconcilePricingAnalytics } from "../src/cron/pricing";
import { statusEventsDb } from "../src/db/status-events";
import { writeVaultJson } from "../src/security/vault";

const VAULT_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY";

const AUTH = {
  authorization: "Bearer dev-api-key",
  origin: "https://x.com",
  "content-type": "application/json",
};

const csv = `Meta rate card,,,,,\nMarket,Currency,Marketing,Utility,Authentication,"Authentication-\nInternational",Service\nBrazil,BRL,0.3217,0.0350,0.0350,n/a,n/a\n`;

describe("pricing API e persistência", () => {
  it("importa rate card validado e torna reimportação idempotente", async () => {
    const payload = {
      source: `https://example.com/meta-rate-${crypto.randomUUID()}.csv`,
      effectiveFrom: "2026-07-01",
      currency: "BRL",
      csv: csv.replace("Meta rate card", `Meta rate card ${crypto.randomUUID()}`),
    };
    const first = await SELF.fetch("https://x.com/api/pricing/rate-cards/import", {
      method: "POST", headers: AUTH, body: JSON.stringify(payload),
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ok: true, imported: true, rows: 3 });
    const second = await SELF.fetch("https://x.com/api/pricing/rate-cards/import", {
      method: "POST", headers: AUTH, body: JSON.stringify(payload),
    });
    expect(await second.json()).toMatchObject({ ok: true, imported: false, rows: 3 });
    const active = await pricingDb(env.DB).activeRateCards("2026-07-16", "BRL");
    expect(active.some((row) => row.market === "Brazil" && row.category === "MARKETING")).toBe(true);
  });

  it("baixa e importa um CSV pela fonte configurada", async () => {
    const previous = globalThis.fetch;
    const source = `https://meta.example/rate-card-${crypto.randomUUID()}.csv`;
    globalThis.fetch = async (input, init) => {
      if (String(input) === source)
        return new Response(csv.replace("Meta rate card", `Meta rate card ${crypto.randomUUID()}`), {
          status: 200,
          headers: { "content-type": "text/csv" },
        });
      return previous(input, init);
    };
    try {
      const response = await SELF.fetch("https://x.com/api/pricing/rate-cards/import-from-url", {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({
          source,
          effectiveFrom: "2026-08-01",
          currency: "BRL",
          kind: "rates",
        }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, imported: true, rows: 3, source });
    } finally {
      globalThis.fetch = previous;
    }
  });

  it("descobre e importa automaticamente o CSV BRL publicado pela Meta", async () => {
    const previous = globalThis.fetch;
    const source = `https://cdn.meta.example/brl-${crypto.randomUUID()}.csv`;
    const officialPage = "https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing";
    const page = String.raw`{\"href\":\"${source.replaceAll("/", "\\/")}\"}`;
    const officialCsv = csv.replace(
      "Meta rate card",
      "Cost per message in BRL on the WhatsApp Business Platform, effective July 1, 2026",
    );
    globalThis.fetch = async (input, init) => {
      if (String(input) === officialPage)
        return new Response(page, { status: 200, headers: { "content-type": "text/html" } });
      if (String(input) === source)
        return new Response(officialCsv, { status: 200, headers: { "content-type": "text/csv" } });
      return previous(input, init);
    };
    try {
      const response = await SELF.fetch("https://x.com/api/pricing/rate-cards/import-official", {
        method: "POST", headers: AUTH, body: JSON.stringify({}),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        ok: true,
        imported: true,
        rows: 3,
        source: officialPage,
        effectiveFrom: "2026-07-01",
      });
    } finally {
      globalThis.fetch = previous;
    }
  });

  it("usa a calculadora oficial quando a página de pricing não expõe CSV direto", async () => {
    const previous = globalThis.fetch;
    const officialPage = "https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing";
    const calculatorPage = "https://business.whatsapp.com/products/platform-pricing#rates";
    const endpoint = "https://whatsappbusiness.com/pt-br/wp-json/wab/v1/pricing";
    const calls: string[] = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url === officialPage)
        return new Response("Rates and tiers effective July 1, 2026", { status: 200 });
      if (url === calculatorPage)
        return new Response(JSON.stringify({ restUrl: endpoint, restNonce: "nonce", wpNonce: "wp-nonce" }), { status: 200 });
      if (url.startsWith(endpoint)) {
        calls.push(url);
        const category = new URL(url).searchParams.get("category");
        const quote = category === "Marketing" ? "0.3217" : "0.0350";
        expect(init?.headers).toMatchObject({ "X-WP-Nonce": "wp-nonce" });
        return new Response(JSON.stringify({ quote, tier_list: [] }), { status: 200 });
      }
      return previous(input, init);
    };
    try {
      const response = await SELF.fetch("https://x.com/api/pricing/rate-cards/import-official", {
        method: "POST", headers: AUTH, body: JSON.stringify({}),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        ok: true,
        imported: true,
        rows: 3,
        source: calculatorPage,
        effectiveFrom: "2026-07-01",
      });
      expect(calls).toHaveLength(3);
      expect(calls.every((url) => new URL(url).searchParams.get("market") === "BR")).toBe(true);
    } finally {
      globalThis.fetch = previous;
    }
  });

  it("exige e importa a tarifa Service da calculadora a partir de 01/10/2026", async () => {
    const previous = globalThis.fetch;
    const officialPage = "https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing";
    const calculatorPage = "https://business.whatsapp.com/products/platform-pricing#rates";
    const endpoint = "https://whatsappbusiness.com/pt-br/wp-json/wab/v1/pricing";
    const calls: string[] = [];
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url === officialPage)
        return new Response("Rates effective October 1, 2026", { status: 200 });
      if (url === calculatorPage)
        return new Response(JSON.stringify({ restUrl: endpoint, restNonce: "nonce", wpNonce: "wp-nonce" }), { status: 200 });
      if (url.startsWith(endpoint)) {
        calls.push(url);
        const category = new URL(url).searchParams.get("category");
        return Response.json({ quote: category === "Marketing" ? "0.3217" : "0.0350" });
      }
      return previous(input);
    };
    let importedChecksum = "";
    try {
      const response = await SELF.fetch("https://x.com/api/pricing/rate-cards/import-official", {
        method: "POST", headers: AUTH, body: JSON.stringify({}),
      });
      expect(response.status).toBe(200);
      const result = await response.json() as { checksum: string };
      importedChecksum = result.checksum;
      expect(result).toMatchObject({
        ok: true, rows: 4, effectiveFrom: "2026-10-01",
      });
      expect(calls.map((url) => new URL(url).searchParams.get("category"))).toContain("Service");
    } finally {
      globalThis.fetch = previous;
      if (importedChecksum) {
        await env.DB.prepare(
          "DELETE FROM pricing_rate_cards WHERE import_id IN (SELECT id FROM pricing_rate_card_imports WHERE checksum=?1)",
        ).bind(importedChecksum).run();
        await env.DB.prepare("DELETE FROM pricing_rate_card_imports WHERE checksum=?1")
          .bind(importedChecksum).run();
      }
    }
  });

  it("rejeita moeda divergente sem ativar importação parcial", async () => {
    const before = (await env.DB.prepare(
      "SELECT COUNT(*) n FROM pricing_rate_card_imports WHERE status='active'",
    ).first<{ n: number }>())!.n;
    const response = await SELF.fetch("https://x.com/api/pricing/rate-cards/import", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({
        source: "https://example.com/invalid.csv",
        effectiveFrom: "2026-07-01",
        currency: "USD",
        csv,
      }),
    });
    expect(response.status).toBe(400);
    const after = (await env.DB.prepare(
      "SELECT COUNT(*) n FROM pricing_rate_card_imports WHERE status='active'",
    ).first<{ n: number }>())!.n;
    expect(after).toBe(before);
  });

  it("persiste a moeda efetiva devolvida pelo analytics da Meta", async () => {
    const previousCurrency = await env.DB.prepare(
      "SELECT value FROM settings WHERE key='pricing_currency'",
    ).first<{ value: string }>();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO settings(key,value)VALUES('whatsapp_phone_id','11111') ON CONFLICT(key) DO UPDATE SET value='11111'",
      ),
      env.DB.prepare(
        "INSERT INTO settings(key,value)VALUES('whatsapp_waba_id','22222') ON CONFLICT(key) DO UPDATE SET value='22222'",
      ),
    ]);
    const previous = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({
      currency: "USD", pricing_analytics: { data: [] },
    }), { status: 200 });
    try {
      const channels = await SELF.fetch("https://x.com/api/whatsapp-channels", { headers: AUTH });
      expect(channels.status).toBe(200);
      const response = await SELF.fetch("https://x.com/api/pricing/analytics/sync", {
        method: "POST", headers: AUTH,
        body: JSON.stringify({
          channelId: "phone_11111", start: 100, end: 200, granularity: "DAILY",
        }),
      });
      expect(response.status).toBe(200);
      expect((await env.DB.prepare(
        "SELECT value FROM settings WHERE key='pricing_currency'",
      ).first<{ value: string }>())?.value).toBe("USD");
      expect((await env.DB.prepare(
        `SELECT s.value FROM settings s
         JOIN whatsapp_accounts a ON s.key='pricing_currency:' || a.id
         JOIN whatsapp_channels c ON c.account_id=a.id
         WHERE c.id='phone_11111'`,
      ).first<{ value: string }>())?.value).toBe("USD");
    } finally {
      globalThis.fetch = previous;
      if (previousCurrency)
        await env.DB.prepare(
          "INSERT INTO settings(key,value)VALUES('pricing_currency',?1) ON CONFLICT(key) DO UPDATE SET value=?1",
        ).bind(previousCurrency.value).run();
      else
        await env.DB.prepare("DELETE FROM settings WHERE key='pricing_currency'").run();
    }
  });

  it("preserva o menor tier_update_time em eventos duplicados ou fora de ordem", async () => {
    const key = crypto.randomUUID();
    const base = {
      wabaId: key,
      region: "BR",
      category: "UTILITY",
      effectiveMonth: "2026-07",
      tier: "0:1000",
      tierUpdateTime: 200,
    };
    expect(await pricingDb(env.DB).upsertTier(base)).toBe(true);
    expect(await pricingDb(env.DB).upsertTier({ ...base, tier: "1001:MAX", tierUpdateTime: 300 })).toBe(false);
    expect(await pricingDb(env.DB).upsertTier({ ...base, tier: "0:500", tierUpdateTime: 100 })).toBe(true);
    const stored = await env.DB.prepare(
      "SELECT tier,tier_update_time FROM pricing_tiers WHERE waba_id=?1",
    ).bind(key).first<{ tier: string; tier_update_time: number }>();
    expect(stored).toEqual({ tier: "0:500", tier_update_time: 100 });
  });

  it("torna analytics idempotente mesmo com dimensões nulas", async () => {
    const db = pricingDb(env.DB);
    const input = {
      wabaId: crypto.randomUUID(),
      granularity: "DAILY",
      currency: "BRL",
      points: [{
        start: 1,
        end: 2,
        country: null,
        pricingCategory: null,
        pricingType: null,
        tier: null,
        phoneNumber: null,
        volume: 1,
        cost: 0.1,
      }],
      raw: {},
    };
    await db.saveAnalyticsPoints(input);
    await db.saveAnalyticsPoints({ ...input, points: [{ ...input.points[0], volume: 2 }] });
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n,MAX(volume) AS volume FROM pricing_analytics_points WHERE waba_id=?1",
    ).bind(input.wabaId).first<{ n: number; volume: number }>();
    expect(row).toEqual({ n: 1, volume: 2 });
  });

  it("atribui a dimensão PHONE da Meta ao canal pelo número comercial da mesma WABA", async () => {
    const suffix = String(Math.floor(1_000_000_000 + Math.random() * 8_999_999_999));
    const wabaId = `71${suffix}`;
    const accountId = `analytics-account-${suffix}`;
    const channelA = `analytics-channel-a-${suffix}`;
    const channelB = `analytics-channel-b-${suffix}`;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name) VALUES(?1,?2,?3)",
      ).bind(accountId, wabaId, `analytics-vault-${suffix}`),
      env.DB.prepare(
        `INSERT INTO whatsapp_channels
         (id,account_id,phone_number_id,display_phone_number,status)
         VALUES(?1,?2,?3,'+55 11 4000-1001','active')`,
      ).bind(channelA, accountId, `81${suffix}`),
      env.DB.prepare(
        `INSERT INTO whatsapp_channels
         (id,account_id,phone_number_id,display_phone_number,status)
         VALUES(?1,?2,?3,'+55 11 4000-1002','active')`,
      ).bind(channelB, accountId, `82${suffix}`),
    ]);
    await pricingDb(env.DB).saveAnalyticsPoints({
      wabaId,
      granularity: "DAILY",
      currency: "BRL",
      points: [
        { start: 1, end: 2, phoneNumber: "551140001001", volume: 1, cost: 0.1 },
        { start: 1, end: 2, phoneNumber: "+55 11 4000-1002", volume: 2, cost: 0.2 },
      ],
      raw: {},
    });
    const rows = (await env.DB.prepare(
      `SELECT phone_number_id,channel_id FROM pricing_analytics_points
       WHERE waba_id=?1 ORDER BY phone_number_id`,
    ).bind(wabaId).all<{ phone_number_id: string; channel_id: string }>()).results;
    expect(rows).toEqual([
      { phone_number_id: "+55 11 4000-1002", channel_id: channelB },
      { phone_number_id: "551140001001", channel_id: channelA },
    ]);
  });

  it("sincroniza Pricing Analytics uma vez por WABA com vários números", async () => {
    const suffix = String(Math.floor(1_000_000_000 + Math.random() * 8_999_999_999));
    const wabaId = `72${suffix}`;
    const accountId = `cron-account-${suffix}`;
    const vaultName = `cron_vault_${suffix}`;
    const channelA = `cron-channel-a-${suffix}`;
    const channelB = `cron-channel-b-${suffix}`;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name,billing_timezone) VALUES(?1,?2,?3,'America/Sao_Paulo')",
      ).bind(accountId, wabaId, vaultName),
      env.DB.prepare(
        `INSERT INTO whatsapp_channels
         (id,account_id,phone_number_id,display_phone_number,status)
         VALUES(?1,?2,?3,'+55 11 4000-2001','active')`,
      ).bind(channelA, accountId, `83${suffix}`),
      env.DB.prepare(
        `INSERT INTO whatsapp_channels
         (id,account_id,phone_number_id,display_phone_number,status)
         VALUES(?1,?2,?3,'+55 11 4000-2002','active')`,
      ).bind(channelB, accountId, `84${suffix}`),
    ]);
    await writeVaultJson(env.DB, VAULT_KEY, vaultName, {
      token: "fixture-token",
      appId: "123456789",
      appSecret: "fixture-secret",
      verifyToken: "fixture-verify",
      callbackUrl: "https://smartzap.test/webhook",
      graphVersion: "v23.0",
    });
    const previous = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = async (input) => {
      const url = String(input);
      const fields = new URL(url).searchParams.get("fields");
      if (!fields?.startsWith("currency,pricing_analytics")) {
        calls.push(url);
        return Response.json({ owner_business_info: { id: `9${suffix}` } });
      }
      if (url.includes(`/${wabaId}?fields=`)) {
        calls.push(url);
        return Response.json({
          currency: "BRL",
          pricing_analytics: { data: [{ data_points: [{
            start: 1,
            end: 2,
            phone_number: calls.length === 2 ? "551140002001" : "551140002002",
            pricing_category: "UTILITY",
            volume: 1,
            cost: 0.1,
          }] }] },
        });
      }
      return previous(input);
    };
    try {
      const result = await reconcilePricingAnalytics({
        ...env,
        SMARTZAP_VAULT_KEY: VAULT_KEY,
      } as unknown as Env, new Date("2026-09-19T12:00:00Z"));
      expect(calls).toHaveLength(3);
      expect(result).toMatchObject({ synced: 2, channels: expect.any(Number) });
      const stored = await env.DB.prepare(
        "SELECT COUNT(DISTINCT channel_id) AS n FROM pricing_analytics_points WHERE waba_id=?1",
      ).bind(wabaId).first<{ n: number }>();
      expect(stored?.n).toBe(2);
      expect(await env.DB.prepare(
        "SELECT business_portfolio_id FROM whatsapp_accounts WHERE id=?1",
      ).bind(accountId).first()).toEqual({ business_portfolio_id: `9${suffix}` });
    } finally {
      globalThis.fetch = previous;
    }
  });

  it("agrega o volume mensal por portfolio e categoria, sem misturar outras empresas", async () => {
    const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
    const wabaId = `61${suffix}`;
    const siblingWabaId = `62${suffix}`;
    const otherWabaId = `63${suffix}`;
    const accountId = `account-${suffix}`;
    const brazilMonthStart = Date.parse("2026-10-01T03:00:00Z") / 1_000;
    const tokyoMonthStart = Date.parse("2026-09-30T15:00:00Z") / 1_000;
    const at = new Date("2026-10-15T12:00:00Z");
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO whatsapp_accounts(
           id,waba_id,business_portfolio_id,credential_vault_name,billing_timezone
         ) VALUES(?1,?2,'portfolio-a','meta_credentials','America/Sao_Paulo'),
                  (?3,?4,'portfolio-a','meta_credentials','Asia/Tokyo'),
                  (?5,?6,'portfolio-b','meta_credentials','UTC')`,
      ).bind(accountId, wabaId, `sibling-${suffix}`, siblingWabaId, `other-${suffix}`, otherWabaId),
      env.DB.prepare(
        `INSERT INTO pricing_analytics_points
         (id,waba_id,period_start,period_end,granularity,country,pricing_category,
          pricing_type,volume,cost,currency,raw_json)
         VALUES(?1,?2,?3,?4,'DAILY','Brazil','UTILITY','REGULAR',900,31.5,'BRL','{}')`,
      ).bind(crypto.randomUUID(), wabaId, brazilMonthStart, brazilMonthStart + 86_400),
      env.DB.prepare(
        `INSERT INTO pricing_analytics_points
         (id,waba_id,period_start,period_end,granularity,country,pricing_category,
          pricing_type,volume,cost,currency,raw_json)
         VALUES(?1,?2,?3,?4,'DAILY','Brazil','UTILITY','REGULAR',5000,175,'BRL','{}')`,
      ).bind(crypto.randomUUID(), siblingWabaId, tokyoMonthStart, tokyoMonthStart + 86_400),
      env.DB.prepare(
        `INSERT INTO pricing_analytics_points
         (id,waba_id,period_start,period_end,granularity,country,pricing_category,
          pricing_type,volume,cost,currency,raw_json)
         VALUES(?1,?2,?3,?4,'DAILY','Brazil','MARKETING','REGULAR',7000,245,'BRL','{}')`,
      ).bind(crypto.randomUUID(), siblingWabaId, tokyoMonthStart, tokyoMonthStart + 86_400),
      env.DB.prepare(
        `INSERT INTO pricing_analytics_points
         (id,waba_id,period_start,period_end,granularity,country,pricing_category,
          pricing_type,volume,cost,currency,raw_json)
         VALUES(?1,?2,?3,?4,'DAILY','Brazil','UTILITY','REGULAR',9000,315,'BRL','{}')`,
      ).bind(crypto.randomUUID(), otherWabaId, brazilMonthStart, brazilMonthStart + 86_400),
    ]);

    await expect(pricingDb(env.DB).monthlyVolumeByMarket({
      accountId,
      category: "UTILITY",
      at,
    })).resolves.toEqual({ Brazil: 5900 });

    await env.DB.prepare(
      "UPDATE whatsapp_accounts SET business_portfolio_id=NULL WHERE id=?1",
    ).bind(accountId).run();
    await expect(pricingDb(env.DB).monthlyVolumeByMarket({
      accountId,
      category: "UTILITY",
      at,
    })).resolves.toBeNull();

    await env.DB.prepare(
      "UPDATE whatsapp_accounts SET business_portfolio_id='portfolio-a' WHERE id=?1",
    ).bind(accountId).run();
    await env.DB.prepare("DELETE FROM pricing_analytics_points WHERE waba_id IN (?1,?2)")
      .bind(wabaId, siblingWabaId).run();
    await expect(pricingDb(env.DB).monthlyVolumeByMarket({
      accountId,
      category: "UTILITY",
      at,
    })).resolves.toBeNull();
  });

  it("avisa sobre rate card do trimestre seguinte somente na janela de 35 dias", async () => {
    expect(nextQuarterStart(new Date("2026-07-16T00:00:00Z")).toISOString()).toBe("2026-10-01T00:00:00.000Z");
    expect(await checkUpcomingRateCard(env, new Date("2026-07-16T00:00:00Z"))).toMatchObject({
      required: false,
      covered: true,
      effectiveFrom: "2026-10-01",
    });
    expect(await checkUpcomingRateCard(env, new Date("2026-09-01T00:00:00Z"))).toMatchObject({
      required: true,
      covered: false,
      effectiveFrom: "2026-10-01",
    });
  });

  it("confirma custo zero somente quando todos os envios têm pricing gratuito da Meta", async () => {
    const campaignId = crypto.randomUUID();
    const contactId = crypto.randomUUID();
    const messageId = `wamid.${crypto.randomUUID()}`;
    await env.DB.prepare(
      "INSERT INTO contacts(id,phone,status) VALUES(?1,?2,'opt_in')",
    ).bind(contactId, `+55${Math.floor(10_000_000_000 + Math.random() * 89_999_999_999)}`).run();
    await env.DB.prepare(
      "INSERT INTO campaigns(id,name,template_name,status,total,sent) VALUES(?1,'pricing','hello_world','sending',1,1)",
    ).bind(campaignId).run();
    await env.DB.prepare(
      `INSERT INTO campaign_contacts(campaign_id,contact_id,phone,status,message_id)
       SELECT ?1,?2,phone,'delivered',?3 FROM contacts WHERE id=?2`,
    ).bind(campaignId, contactId, messageId).run();
    const db = pricingDb(env.DB);
    expect(await db.reconcileCampaignCost(campaignId)).toMatchObject({ reconciled: false });
    await db.recordMessagePricing({
      messageId,
      campaignId,
      contactId,
      pricingType: "free_customer_service",
      pricingCategory: "SERVICE",
      currency: "BRL",
    });
    expect(await db.reconcileCampaignCost(campaignId)).toEqual({
      reconciled: true,
      amount: 0,
      currency: "BRL",
    });
    expect(await db.latestConfirmedCampaignCost(campaignId)).toMatchObject({
      state: "actual_from_meta",
      amount: 0,
      currency: "BRL",
      source: "meta_message_status_pricing",
    });
  });

  it("conta service entregue uma vez por wamid, por canal e mes do provedor", async () => {
    const suffix = String(Math.floor(Math.random() * 900_000_000) + 100_000_000);
    const accountId = `pricing-account-${suffix}`;
    const channelId = `pricing-channel-${suffix}`;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name,billing_timezone) VALUES(?1,?2,'meta_credentials','America/Sao_Paulo')",
      ).bind(accountId, `77${suffix}`),
      env.DB.prepare(
        "INSERT INTO whatsapp_channels(id,account_id,phone_number_id,connection_mode,status) VALUES(?1,?2,?3,'cloud_api_exclusive','active')",
      ).bind(channelId, accountId, `88${suffix}`),
    ]);
    const db = statusEventsDb(env.DB);
    const messageId = `wamid.${crypto.randomUUID()}`;
    await db.insertMany([
      {
        event_kind: "message_status", event_key: crypto.randomUUID(),
        waba_id: `77${suffix}`, phone_number_id: `88${suffix}`, channel_id: channelId,
        message_id: messageId, status: "delivered", raw: "{}",
        pricing_type: "free_customer_service", pricing_category: "SERVICE",
        provider_timestamp: Date.parse("2026-10-10T12:00:00Z") / 1_000,
      },
      {
        event_kind: "message_status", event_key: crypto.randomUUID(),
        waba_id: `77${suffix}`, phone_number_id: `88${suffix}`, channel_id: channelId,
        message_id: messageId, status: "read", raw: "{}",
        pricing_type: "free_customer_service", pricing_category: "SERVICE",
        provider_timestamp: Date.parse("2026-10-10T12:01:00Z") / 1_000,
      },
      {
        event_kind: "message_status", event_key: crypto.randomUUID(),
        waba_id: `77${suffix}`, phone_number_id: `88${suffix}`, channel_id: channelId,
        message_id: `wamid.${crypto.randomUUID()}`, status: "delivered", raw: "{}",
        pricing_type: "free_entry_point", pricing_category: "SERVICE",
        provider_timestamp: Date.parse("2026-10-10T12:02:00Z") / 1_000,
      },
    ]);
    expect(await db.deliveredServiceCount({
      channelId,
      startTimestamp: Date.parse("2026-10-01T03:00:00Z") / 1_000,
      endTimestamp: Date.parse("2026-11-01T03:00:00Z") / 1_000,
    })).toBe(1);
  });

  it("reconcilia o valor agregado do Pricing Analytics com uma campanha inequívoca", async () => {
    const campaignId = crypto.randomUUID();
    const contactId = crypto.randomUUID();
    const messageId = `wamid.${crypto.randomUUID()}`;
    const wabaId = crypto.randomUUID().replaceAll("-", "");
    const otherWabaId = crypto.randomUUID().replaceAll("-", "");
    const accountId = `account-${crypto.randomUUID()}`;
    const channelId = `channel-${crypto.randomUUID()}`;
    const previousWaba = await env.DB.prepare(
      "SELECT value FROM settings WHERE key='whatsapp_waba_id'",
    ).first<{ value: string }>();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO settings(key,value)VALUES('whatsapp_waba_id',?1) ON CONFLICT(key) DO UPDATE SET value=?1",
      ).bind(otherWabaId),
      env.DB.prepare(
        "INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name) VALUES(?1,?2,?3)",
      ).bind(accountId, wabaId, `vault-${accountId}`),
      env.DB.prepare(
        `INSERT INTO whatsapp_channels(id,account_id,phone_number_id,connection_mode,is_default,status)
         VALUES(?1,?2,?3,'cloud_api_exclusive',0,'active')`,
      ).bind(channelId, accountId, `phone-${crypto.randomUUID()}`),
      env.DB.prepare(
        "INSERT INTO contacts(id,phone,status) VALUES(?1,?2,'opt_in')",
      ).bind(contactId, `+55${Math.floor(10_000_000_000 + Math.random() * 89_999_999_999)}`),
      env.DB.prepare(
        "INSERT INTO campaigns(id,name,template_name,status,total,sent,created_at,channel_id) VALUES(?1,'analytics','hello_world','completed',1,1,'2026-07-16 14:00:00',?2)",
      ).bind(campaignId, channelId),
      env.DB.prepare(
        `INSERT INTO campaign_contacts(campaign_id,contact_id,phone,status,message_id)
         SELECT ?1,?2,phone,'delivered',?3 FROM contacts WHERE id=?2`,
      ).bind(campaignId, contactId, messageId),
      env.DB.prepare(
        `INSERT INTO pricing_analytics_points
         (id,waba_id,period_start,period_end,granularity,country,pricing_category,
          pricing_type,volume,cost,currency,raw_json,channel_id)
         VALUES(?1,?2,?3,?4,'DAILY','BR','MARKETING','REGULAR',1,0.0625,'USD','{}',?5)`,
      ).bind(
        crypto.randomUUID(), wabaId,
        Math.floor(Date.parse("2026-07-16T03:00:00Z") / 1_000),
        Math.floor(Date.parse("2026-07-17T03:00:00Z") / 1_000),
        channelId,
      ),
      env.DB.prepare(
        `INSERT INTO pricing_analytics_points
         (id,waba_id,period_start,period_end,granularity,country,pricing_category,
          pricing_type,volume,cost,currency,raw_json,channel_id)
         VALUES(?1,?2,?3,?4,'DAILY','BR','MARKETING','REGULAR',1,9,'USD','{}',NULL)`,
      ).bind(
        crypto.randomUUID(), otherWabaId,
        Math.floor(Date.parse("2026-07-16T03:00:00Z") / 1_000),
        Math.floor(Date.parse("2026-07-17T03:00:00Z") / 1_000),
      ),
    ]);
    const db = pricingDb(env.DB);
    await db.recordMessagePricing({
      messageId,
      campaignId,
      contactId,
      pricingType: "regular",
      pricingCategory: "marketing",
      countryIso: "BR",
      currency: "BRL",
    });
    expect(await db.reconcilePendingCampaignCosts()).toMatchObject({
      scanned: 1,
      reconciled: 1,
      ambiguous: 0,
    });
    expect(await db.latestConfirmedCampaignCost(campaignId)).toMatchObject({
      state: "actual_from_meta",
      amount: 0.0625,
      currency: "USD",
      source: "meta_pricing_analytics",
    });
    expect(await env.DB.prepare(
      "SELECT state,amount,currency FROM message_cost_reconciliation WHERE message_id=?1",
    ).bind(messageId).first()).toEqual({
      state: "actual_from_meta",
      amount: 0.0625,
      currency: "USD",
    });
    if (previousWaba)
      await env.DB.prepare(
        "INSERT INTO settings(key,value)VALUES('whatsapp_waba_id',?1) ON CONFLICT(key) DO UPDATE SET value=?1",
      ).bind(previousWaba.value).run();
    else await env.DB.prepare("DELETE FROM settings WHERE key='whatsapp_waba_id'").run();
  });

  it("falha fechado em lote parcial e não ativa o rate card", async () => {
    const checksum = crypto.randomUUID();
    const rows = Array.from({ length: 60 }, (_, index) => ({
      source: "https://example.com/partial.csv",
      checksum,
      effectiveFrom: "2026-07-01",
      currency: "BRL",
      market: `Market ${index}`,
      countryIso: null,
      category: "UTILITY" as const,
      tierFrom: 0,
      tierTo: null,
      unitPrice: 0.03,
    }));
    rows[59] = { ...rows[58] };
    await expect(pricingDb(env.DB).importRateCards({
      source: "https://example.com/partial.csv",
      checksum,
      effectiveFrom: "2026-07-01",
      currency: "BRL",
      rows,
    })).rejects.toThrow();
    expect(await env.DB.prepare(
      "SELECT status FROM pricing_rate_card_imports WHERE checksum=?1",
    ).bind(checksum).first()).toEqual({ status: "failed" });
    expect((await env.DB.prepare(
      `SELECT COUNT(*) n FROM pricing_rate_cards r
       JOIN pricing_rate_card_imports i ON i.id=r.import_id
       WHERE i.checksum=?1 AND i.status='active'`,
    ).bind(checksum).first<{ n: number }>())?.n).toBe(0);
  });

  it("expõe a cobrança Service por mensagem e exige fuso confirmado", async () => {
    const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
    const accountWithTimezone = `account-priced-${suffix}`;
    const accountWithoutTimezone = `account-unpriced-${suffix}`;
    const channelWithTimezone = `channel-priced-${suffix}`;
    const channelWithoutTimezone = `channel-unpriced-${suffix}`;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name,billing_timezone)
         VALUES(?1,?2,'meta_credentials','America/Sao_Paulo'),(?3,?4,'meta_credentials',NULL)`,
      ).bind(accountWithTimezone, `8${suffix}`, accountWithoutTimezone, `9${suffix}`),
      env.DB.prepare(
        `INSERT INTO whatsapp_channels(id,account_id,phone_number_id,connection_mode,is_default,status)
         VALUES(?1,?2,?3,'cloud_api_exclusive',0,'active'),
               (?4,?5,?6,'cloud_api_exclusive',0,'active')`,
      ).bind(
        channelWithTimezone, accountWithTimezone, `7${suffix}`,
        channelWithoutTimezone, accountWithoutTimezone, `6${suffix}`,
      ),
    ]);

    const response = await SELF.fetch("https://x.com/api/pricing/channels/status", { headers: AUTH });
    expect(response.status).toBe(200);
    const body = await response.json() as { items: Array<Record<string, unknown>> };
    expect(body.items).toContainEqual(expect.objectContaining({
      channelId: channelWithTimezone,
      available: true,
      servicePricingModel: "per_message",
      effective: false,
      authoritative: true,
    }));
    expect(body.items).toContainEqual(expect.objectContaining({
      channelId: channelWithoutTimezone,
      available: false,
      billingTimezone: null,
    }));
  });
});
