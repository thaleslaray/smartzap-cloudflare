import { pricingDb } from "../db/pricing";
import { settingsDb } from "../db/settings";
import { getCredentialsForChannelId } from "../whatsapp/credentials";
import { fetchPricingAnalytics } from "../whatsapp/pricing-analytics";
import { whatsappChannelsDb } from "../db/whatsapp-channels";
import { billingMonthBounds } from "../domain/pricing";
import { getEmbeddedSignupWaba } from "../whatsapp/embedded-signup";

export function nextQuarterStart(now: Date): Date {
  const quarter = Math.floor(now.getUTCMonth() / 3);
  const nextMonth = (quarter + 1) * 3;
  return new Date(Date.UTC(
    now.getUTCFullYear() + (nextMonth >= 12 ? 1 : 0),
    nextMonth % 12,
    1,
  ));
}

export async function checkUpcomingRateCard(env: Env, now = new Date()) {
  const next = nextQuarterStart(now);
  const daysUntil = Math.ceil((next.getTime() - now.getTime()) / 86_400_000);
  if (daysUntil > 35) return { required: false, covered: true, effectiveFrom: next.toISOString().slice(0, 10) };
  const effectiveFrom = next.toISOString().slice(0, 10);
  const row = await env.DB.prepare(
    `SELECT id FROM pricing_rate_card_imports
     WHERE status='active' AND effective_from>=?1
     ORDER BY effective_from ASC LIMIT 1`,
  ).bind(effectiveFrom).first<{ id: string }>();
  return { required: true, covered: Boolean(row), effectiveFrom };
}

export async function reconcilePricingAnalytics(env: Env, now = new Date()) {
  const settings = settingsDb(env.DB);
  const day = now.toISOString().slice(0, 10);
  const channels = (await whatsappChannelsDb(env.DB).list())
    .filter((channel) => channel.status === "active");
  const end = Math.floor(now.getTime() / 1000);
  let points = 0;
  let changed = 0;
  let synced = 0;
  let skipped = 0;
  const failures: Array<{ channelId: string; error: string }> = [];
  const channelsByAccount = new Map<string, typeof channels>();
  for (const channel of channels) {
    const siblings = channelsByAccount.get(channel.accountId) ?? [];
    siblings.push(channel);
    channelsByAccount.set(channel.accountId, siblings);
  }
  for (const accountChannels of channelsByAccount.values()) {
    const channel = accountChannels[0];
    const syncKey = `pricing_analytics_last_sync_day:${channel.accountId}`;
    if ((await settings.get(syncKey)) === day) {
      skipped += accountChannels.length;
      continue;
    }
    const credentials = await getCredentialsForChannelId(env, channel.id);
    if (!credentials?.wabaId) {
      failures.push(...accountChannels.map(({ id }) => ({
        channelId: id,
        error: "credenciais indisponiveis",
      })));
      continue;
    }
    if (!channel.billingTimezone) {
      failures.push(...accountChannels.map(({ id }) => ({
        channelId: id,
        error: "fuso de cobranca da WABA nao confirmado",
      })));
      continue;
    }
    let monthStart: number;
    try {
      monthStart = billingMonthBounds(now, channel.billingTimezone).startTimestamp;
    } catch {
      failures.push(...accountChannels.map(({ id }) => ({
        channelId: id,
        error: "fuso de cobranca da WABA invalido",
      })));
      continue;
    }
    try {
      if (!channel.businessPortfolioId) {
        try {
          const owner = await getEmbeddedSignupWaba({
            wabaId: credentials.wabaId,
            token: credentials.token,
            graphVersion: credentials.graphVersion,
          });
          await whatsappChannelsDb(env.DB).recordBusinessPortfolio(
            credentials.wabaId,
            owner.businessPortfolioId,
          );
        } catch (error) {
          console.warn(JSON.stringify({
            level: "warn",
            msg: "portfolio empresarial da WABA nao confirmado",
            channelId: channel.id,
            error: error instanceof Error ? error.message : String(error),
          }));
        }
      }
      const result = await fetchPricingAnalytics({
        token: credentials.token,
        version: credentials.graphVersion,
        wabaId: credentials.wabaId,
        start: monthStart,
        end,
        granularity: "DAILY",
      });
      points += result.points.length;
      changed += await pricingDb(env.DB).saveAnalyticsPoints({
        wabaId: credentials.wabaId,
        granularity: "DAILY",
        currency: result.currency,
        points: result.points,
        raw: result.raw,
      });
      // A granularidade diária serve para volume tiers; a meia hora permite
      // atribuir o custo agregado sem misturar disparos do mesmo dia.
      try {
        const granular = await fetchPricingAnalytics({
          token: credentials.token,
          version: credentials.graphVersion,
          wabaId: credentials.wabaId,
          start: monthStart,
          end,
          granularity: "HALF_HOUR",
        });
        points += granular.points.length;
        await pricingDb(env.DB).saveAnalyticsPoints({
          wabaId: credentials.wabaId,
          granularity: "HALF_HOUR",
          currency: granular.currency,
          points: granular.points,
          raw: granular.raw,
        });
      } catch (error) {
        console.warn(JSON.stringify({
          level: "warn",
          msg: "pricing analytics HALF_HOUR nao sincronizado",
          channelId: channel.id,
          error: error instanceof Error ? error.message : String(error),
        }));
      }
      if (result.currency) {
        await settings.set(`pricing_currency:${channel.accountId}`, result.currency);
        await settings.set("pricing_currency", result.currency);
      }
      await settings.set(syncKey, day);
      synced += accountChannels.length;
    } catch (error) {
      failures.push(...accountChannels.map(({ id }) => ({
        channelId: id,
        error: error instanceof Error ? error.message : String(error),
      })));
    }
  }
  const reconciliation = await pricingDb(env.DB).reconcilePendingCampaignCosts();
  return {
    skipped: synced === 0 && failures.length === 0,
    channels: channels.length,
    synced,
    skippedChannels: skipped,
    points,
    changed,
    failures,
    reconciliation,
  };
}
