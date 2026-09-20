import { Hono } from "hono";
import { z } from "zod";
import { conversationsDb } from "../db/conversations";
import { conversionsDb } from "../db/conversions";
import { conversionReconciliationDb } from "../db/conversion-reconciliation";
import { capiAccountsDb } from "../db/capi-accounts";
import { whatsappChannelsDb } from "../db/whatsapp-channels";
import { ConversionEventInputSchema } from "../domain/conversions";
import { getCredentialsForChannelId, getCredentialsForWaba } from "../whatsapp/credentials";
import { businessMessagingCapi } from "../whatsapp/conversions";
import { probeMeta } from "../whatsapp/health";
import { readJsonBody } from "./body";
import type { ConversionQueueEvent } from "../queue/conversion-consumer";
import { reconcileMetaConversions } from "../cron/conversion-reconciliation";

const ConversationIdSchema = z.string().uuid();
const EventIdSchema = z.string().uuid();
const DatasetMutationSchema = z.object({ confirm: z.literal(true) }).strict();
const CancelEventSchema = z.object({
  confirm: z.literal(true),
  reason: z.string().trim().min(3).max(500),
}).strict();
const CanaryBase = {
  confirm: z.literal(true),
  marketingAccessConfirmed: z.literal(true),
  conversationId: z.string().uuid(),
  attributionId: z.string().uuid(),
};
const CanarySchema = z.discriminatedUnion("operatingMode", [
  z.object({
    ...CanaryBase,
    operatingMode: z.literal("direct"),
    ownBusinessDataConfirmed: z.literal(true),
  }).strict(),
  z.object({
    ...CanaryBase,
    operatingMode: z.literal("partner"),
    manageEventsAdvancedAccessConfirmed: z.literal(true),
  }).strict(),
]);
const ActivationSchema = z.union([
  z.object({ enabled: z.literal(false) }).strict(),
  z.object({
    enabled: z.literal(true),
    confirm: z.literal(true),
    marketingAccessConfirmed: z.literal(true),
    operatingMode: z.literal("direct"),
    ownBusinessDataConfirmed: z.literal(true),
  }).strict(),
  z.object({
    enabled: z.literal(true),
    confirm: z.literal(true),
    marketingAccessConfirmed: z.literal(true),
    operatingMode: z.literal("partner"),
    manageEventsAdvancedAccessConfirmed: z.literal(true),
  }).strict(),
]);
const SummaryQuerySchema = z.coerce.number().int().refine(
  (value): value is 7 | 30 | 90 => [7, 30, 90].includes(value),
  "período inválido",
);
const ReconciliationMutationSchema = z.object({ confirm: z.literal(true) }).strict();
const ReconciliationConfigurationSchema = z.object({
  confirm: z.literal(true),
  adAccountId: z.string().trim().regex(/^(?:act_)?\d{5,32}$/),
}).strict();

async function capiContext(env: Env, requestedChannelId?: string | null) {
  const channels = whatsappChannelsDb(env.DB);
  const channel = requestedChannelId
    ? await channels.getById(requestedChannelId)
    : await channels.getDefault();
  if (!channel || channel.status === "offboarded") return null;
  let config = await capiAccountsDb(env.DB).get(channel.accountId);
  const legacyAdAccountId = env.META_AD_ACCOUNT_ID?.replace(/^act_/, "").trim() ?? "";
  if (
    channel.isDefault && !config.adAccountId && /^\d{5,32}$/.test(legacyAdAccountId)
  ) config = await capiAccountsDb(env.DB).update(channel.accountId, {
    adAccountId: legacyAdAccountId,
  });
  return {
    channel,
    credentials: await getCredentialsForChannelId(env, channel.id),
    config,
  };
}

function asNumber(value: unknown) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function asString(value: unknown) {
  return typeof value === "string" ? value : "";
}

function unitCost(spendMinor: number, resultCount: number) {
  return resultCount > 0 ? Math.round(spendMinor / resultCount) : null;
}

async function reconciliationView(
  env: Env,
  days: 7 | 30 | 90,
  accountId: string,
  wabaId: string,
  adAccountId: string | null,
) {
  const raw = await conversionReconciliationDb(env.DB).summary(days, accountId, wabaId);
  const localAttributions = new Map(
    raw.localAttributions.map((row) => {
      const item = row as Record<string, unknown>;
      return [asString(item.ad_id), asNumber(item.conversations)] as const;
    }),
  );
  const localEvents = new Map<string, {
    lead: number;
    qualified: number;
    purchase: number;
    purchaseValueMinor: number;
    latestEventAt: number;
  }>();
  for (const row of raw.localEvents) {
    const item = row as Record<string, unknown>;
    const adId = asString(item.ad_id);
    const current = localEvents.get(adId) ?? {
      lead: 0,
      qualified: 0,
      purchase: 0,
      purchaseValueMinor: 0,
      latestEventAt: 0,
    };
    const accepted = asNumber(item.accepted);
    if (item.event_name === "LeadSubmitted") current.lead += accepted;
    if (item.event_name === "QualifiedLead") current.qualified += accepted;
    if (item.event_name === "Purchase") {
      current.purchase += accepted;
      current.purchaseValueMinor += asNumber(item.value_minor);
    }
    current.latestEventAt = Math.max(current.latestEventAt, asNumber(item.latest_event_at));
    localEvents.set(adId, current);
  }

  const ads = raw.providerAds.map((row) => {
    const item = row as Record<string, unknown>;
    const adId = asString(item.ad_id);
    const spendMinor = asNumber(item.spend_minor);
    const conversationsStarted = asNumber(item.conversations_started);
    const leads = asNumber(item.leads);
    const qualifiedLeads = asNumber(item.qualified_leads);
    const purchases = asNumber(item.purchases);
    const purchaseValueMinor = asNumber(item.purchase_value_minor);
    const local = localEvents.get(adId) ?? {
      lead: 0,
      qualified: 0,
      purchase: 0,
      purchaseValueMinor: 0,
      latestEventAt: 0,
    };
    return {
      campaignId: asString(item.campaign_id),
      campaignName: asString(item.campaign_name),
      adsetId: asString(item.adset_id),
      adsetName: asString(item.adset_name),
      adId,
      adName: asString(item.ad_name),
      currency: asString(item.currency),
      firstDay: asString(item.first_day),
      lastDay: asString(item.last_day),
      fetchedAt: asString(item.fetched_at),
      spendMinor,
      impressions: asNumber(item.impressions),
      reach: asNumber(item.reach),
      clicks: asNumber(item.clicks),
      inlineLinkClicks: asNumber(item.inline_link_clicks),
      messagingConnections: asNumber(item.messaging_connections),
      conversationsStarted,
      leads,
      qualifiedLeads,
      purchases,
      purchaseValueMinor,
      costPerConversationMinor: unitCost(spendMinor, conversationsStarted),
      costPerLeadMinor: unitCost(spendMinor, leads),
      costPerQualifiedLeadMinor: unitCost(spendMinor, qualifiedLeads),
      costPerPurchaseMinor: unitCost(spendMinor, purchases),
      roas: spendMinor > 0 && purchaseValueMinor > 0
        ? Number((purchaseValueMinor / spendMinor).toFixed(2))
        : null,
      smartZap: {
        conversations: localAttributions.get(adId) ?? 0,
        acceptedLeads: local.lead,
        acceptedQualifiedLeads: local.qualified,
        acceptedPurchases: local.purchase,
        informedPurchaseValueMinor: local.purchaseValueMinor,
      },
    };
  });

  const totals = raw.providerTotals.map((row) => {
    const item = row as Record<string, unknown>;
    const spendMinor = asNumber(item.spend_minor);
    const conversationsStarted = asNumber(item.conversations_started);
    const leads = asNumber(item.leads);
    const qualifiedLeads = asNumber(item.qualified_leads);
    const purchases = asNumber(item.purchases);
    const purchaseValueMinor = asNumber(item.purchase_value_minor);
    return {
      currency: asString(item.currency),
      spendMinor,
      impressions: asNumber(item.impressions),
      reach: asNumber(item.reach),
      clicks: asNumber(item.clicks),
      inlineLinkClicks: asNumber(item.inline_link_clicks),
      messagingConnections: asNumber(item.messaging_connections),
      conversationsStarted,
      leads,
      qualifiedLeads,
      purchases,
      purchaseValueMinor,
      costPerConversationMinor: unitCost(spendMinor, conversationsStarted),
      costPerLeadMinor: unitCost(spendMinor, leads),
      costPerQualifiedLeadMinor: unitCost(spendMinor, qualifiedLeads),
      costPerPurchaseMinor: unitCost(spendMinor, purchases),
      roas: spendMinor > 0 && purchaseValueMinor > 0
        ? Number((purchaseValueMinor / spendMinor).toFixed(2))
        : null,
    };
  });

  const alerts: Array<{
    severity: "info" | "warning" | "critical";
    code: string;
    title: string;
    detail: string;
  }> = [];
  const lastRun = raw.latestRun;
  const lastSuccess = raw.latestSuccessfulRun;
  if (!adAccountId)
    alerts.push({
      severity: "critical",
      code: "ad_account_missing",
      title: "Conta de anúncios não configurada",
      detail: "A sincronização de investimento e atribuição está desativada.",
    });
  if (!lastSuccess)
    alerts.push({
      severity: "warning",
      code: "never_synced",
      title: "A Meta ainda não foi sincronizada",
      detail: "Use Sincronizar agora para buscar gasto e resultados atribuídos.",
    });
  if (lastRun?.status === "failed")
    alerts.push({
      severity: "warning",
      code: "last_sync_failed",
      title: "A última sincronização falhou",
      detail: lastRun.error_detail || "O último retrato válido foi preservado.",
    });
  const lastSuccessMs = lastSuccess?.completed_at
    ? Date.parse(`${lastSuccess.completed_at.replace(" ", "T")}Z`)
    : Number.NaN;
  if (Number.isFinite(lastSuccessMs) && Date.now() - lastSuccessMs > 8 * 60 * 60 * 1000)
    alerts.push({
      severity: "warning",
      code: "stale_sync",
      title: "Dados da Meta estão atrasados",
      detail: "A última sincronização válida tem mais de 8 horas.",
    });
  if (lastSuccess && ads.length === 0)
    alerts.push({
      severity: "info",
      code: "no_insights",
      title: "Nenhum anúncio com dados no período",
      detail: `A sincronização funcionou, mas a Meta não retornou mídia nos últimos ${days} dias.`,
    });

  const olderThan48h = Math.floor(Date.now() / 1000) - 48 * 60 * 60;
  for (const ad of ads) {
    const local = localEvents.get(ad.adId);
    if (!local || !local.latestEventAt || local.latestEventAt > olderThan48h) continue;
    const pending = [
      ["lead", local.lead, ad.leads],
      ["lead qualificado", local.qualified, ad.qualifiedLeads],
      ["compra", local.purchase, ad.purchases],
    ].find(([, acceptedCount, attributedCount]) => Number(acceptedCount) > Number(attributedCount));
    if (pending)
      alerts.push({
        severity: "warning",
        code: `attribution_gap_${ad.adId}`,
        title: `Resultado sem atribuição agregada: ${pending[0]}`,
        detail: `${ad.adName}: SmartZap aceito ${pending[1]}, Meta atribuiu ${pending[2]} após 48 horas.`,
      });
  }

  return {
    days,
    state: !lastSuccess ? "not_synced" : alerts.some((item) => item.severity !== "info")
      ? "attention"
      : "healthy",
    configuration: {
      adAccountConfigured: Boolean(adAccountId),
      adAccountId,
      adAccountSuffix: adAccountId?.slice(-4) ?? null,
      graphVersion: env.META_GRAPH_VERSION || null,
    },
    latestRun: lastRun,
    latestSuccessfulRun: lastSuccess,
    datasetQuality: raw.datasetQuality,
    totals,
    ads,
    alerts,
  };
}

type AccessRequirements = {
  marketingAccessConfirmed: boolean;
  operatingMode: "direct" | "partner" | null;
  ownBusinessDataConfirmed: boolean;
  manageEventsAdvancedAccessConfirmed: boolean;
};

function accessRequirementsFromBody(body: {
  marketingAccessConfirmed: true;
  operatingMode: "direct" | "partner";
  ownBusinessDataConfirmed?: true;
  manageEventsAdvancedAccessConfirmed?: true;
}): AccessRequirements {
  return {
    marketingAccessConfirmed: true,
    operatingMode: body.operatingMode,
    ownBusinessDataConfirmed:
      body.operatingMode === "direct" && body.ownBusinessDataConfirmed === true,
    manageEventsAdvancedAccessConfirmed:
      body.operatingMode === "partner" &&
      body.manageEventsAdvancedAccessConfirmed === true,
  };
}

async function capiDiagnostics(
  env: Env,
  options?: { accessRequirements?: AccessRequirements; channelId?: string | null },
) {
  const context = await capiContext(env, options?.channelId);
  const config = context?.config;
  const storedDatasetId = config?.datasetId ?? null;
  const canaryEventId = config?.canaryEventId ?? null;
  const canaryAcceptedAt = config?.canaryAcceptedAt ?? null;
  const canaryDatasetId = config?.canaryDatasetId ?? null;
  const marketingAccessConfirmed =
    options?.accessRequirements?.marketingAccessConfirmed ?? config?.marketingAccessConfirmed ?? false;
  const operatingMode = options?.accessRequirements?.operatingMode ?? config?.operatingMode ?? null;
  const ownBusinessDataConfirmed =
    options?.accessRequirements?.ownBusinessDataConfirmed ?? config?.ownBusinessDataConfirmed ?? false;
  const manageEventsAdvancedAccessConfirmed =
    options?.accessRequirements?.manageEventsAdvancedAccessConfirmed ?? config?.manageEventsAdvancedAccessConfirmed ?? false;
  const advancedAccessRequired = operatingMode === "partner"
    ? true
    : operatingMode === "direct"
      ? false
      : null;
  const accessRequirementsReady = Boolean(
    marketingAccessConfirmed && (
      (operatingMode === "direct" && ownBusinessDataConfirmed) ||
      (operatingMode === "partner" && manageEventsAdvancedAccessConfirmed)
    ),
  );
  const credentials = context?.credentials ?? null;
  if (!credentials) {
    return {
      enabled: false,
      ready: false,
      verificationStatus: "configuration_missing" as const,
      graphVersion: env.META_GRAPH_VERSION || null,
      wabaId: null,
      permissions: {
        whatsappBusinessManagement: null,
        whatsappBusinessManageEvents: null,
        marketingAccessConfirmed,
        operatingMode,
        ownBusinessDataConfirmed,
        advancedAccessRequired,
        manageEventsAdvancedAccessConfirmed,
      },
      dataset: { status: "unknown" as const, id: null, storedId: storedDatasetId },
      canary: {
        eventId: canaryEventId,
        status: null,
        accepted: false,
        acceptedAt: canaryAcceptedAt,
      },
      technicalPrerequisitesReady: false,
      prerequisitesReady: false,
      message: "Configure a conexão oficial do WhatsApp antes de ativar conversões.",
    };
  }

  const [meta, datasetResult] = await Promise.all([
    probeMeta(credentials),
    businessMessagingCapi({
      token: credentials.token,
      graphVersion: credentials.graphVersion,
    }).getDataset(credentials.wabaId),
  ]);
  const scopes = meta.health?.tokenScopes ?? null;
  const capiConnectionLive = Boolean(
    meta.health?.tokenValid === true &&
    meta.health?.tokenAppMatches === true &&
    meta.health?.phoneBelongsToWaba === true,
  );
  const management = scopes
    ? scopes.includes("whatsapp_business_management")
    : null;
  const manageEvents = scopes
    ? scopes.includes("whatsapp_business_manage_events")
    : null;
  const datasetId = datasetResult.ok ? datasetResult.datasetId : null;
  const datasetStatus = datasetResult.ok
    ? datasetId ? "found" as const : "missing" as const
    : "unknown" as const;
  const datasetVerified = Boolean(
    datasetId &&
    storedDatasetId === datasetId,
  );
  const technicalPrerequisitesReady = Boolean(
    capiConnectionLive &&
    management === true &&
    manageEvents === true &&
    datasetId &&
    datasetVerified,
  );
  const prerequisitesReady = Boolean(
    technicalPrerequisitesReady &&
    accessRequirementsReady,
  );
  const canaryStatus = canaryEventId
    ? await conversionsDb(env.DB).deliveryStatus(canaryEventId)
    : null;
  const canaryAccepted = Boolean(
    canaryEventId &&
    canaryStatus?.delivery_status === "accepted" &&
    canaryStatus.events_received === 1 &&
    canaryAcceptedAt &&
    canaryDatasetId === datasetId,
  );
  const ready = prerequisitesReady && canaryAccepted;
  return {
    enabled: config?.enabled === true && ready,
    ready,
    verificationStatus: meta.verificationStatus,
    graphVersion: credentials.graphVersion,
    wabaId: credentials.wabaId,
    permissions: {
      whatsappBusinessManagement: management,
      whatsappBusinessManageEvents: manageEvents,
      marketingAccessConfirmed,
      operatingMode,
      ownBusinessDataConfirmed,
      advancedAccessRequired,
      manageEventsAdvancedAccessConfirmed,
    },
    dataset: {
      status: datasetStatus,
      id: datasetId,
      storedId: storedDatasetId,
      verified: datasetVerified,
      retryable: datasetResult.ok ? false : datasetResult.retryable,
      error: datasetResult.ok ? null : datasetResult.detail,
    },
    canary: {
      eventId: canaryEventId,
      status: typeof canaryStatus?.delivery_status === "string"
        ? canaryStatus.delivery_status
        : null,
      accepted: canaryAccepted,
      acceptedAt: canaryAcceptedAt,
      error: typeof canaryStatus?.last_error_detail === "string"
        ? canaryStatus.last_error_detail
        : null,
    },
    technicalPrerequisitesReady,
    prerequisitesReady,
    meta: {
      live: capiConnectionLive,
      retryable: meta.retryable,
      error: capiConnectionLive ? null : meta.error,
    },
    message: ready
      ? "Conversões Meta estão prontas para uso."
      : management === false || manageEvents === false
        ? "O token precisa dos escopos whatsapp_business_management e whatsapp_business_manage_events."
        : datasetStatus === "missing"
            ? "A WABA ainda não possui Dataset associado."
            : datasetStatus === "unknown"
              ? "Não foi possível confirmar o Dataset agora."
              : !datasetVerified
                ? "O Dataset encontrado ainda precisa ser verificado pelo SmartZap."
                : operatingMode === null
                  ? "Confirme se o SmartZap opera somente a WABA própria ou WABAs de clientes."
                  : operatingMode === "direct" && !ownBusinessDataConfirmed
                    ? "Confirme que a integração acessa somente dados da própria empresa."
                    : operatingMode === "partner" && !manageEventsAdvancedAccessConfirmed
                      ? "Solicite e confirme o acesso avançado a whatsapp_business_manage_events para operar WABAs de clientes."
                      : !marketingAccessConfirmed
                        ? "Confirme o Marketing API Access Tier no App Dashboard."
                : !canaryAccepted
                  ? "Execute e confirme o evento controlado antes de ativar conversões."
                : (capiConnectionLive ? null : meta.error) ?? "Configuração de conversões incompleta.",
  };
}

export const conversionsRoutes = new Hono<{ Bindings: Env }>()
  .get("/diagnostics", async (c) => c.json(await capiDiagnostics(c.env, {
    channelId: c.req.query("channelId") ?? null,
  })))
  .post("/dataset", async (c) => {
    const raw = await readJsonBody(c, 4_096);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = DatasetMutationSchema.safeParse(raw.value);
    if (!body.success)
      return c.json({ error: "confirmação explícita obrigatória" }, 400);
    const context = await capiContext(c.env, c.req.query("channelId") ?? null);
    const credentials = context?.credentials;
    if (!context || !credentials)
      return c.json({ error: "WhatsApp oficial não configurado" }, 409);
    const meta = await probeMeta(credentials);
    const scopes = meta.health?.tokenScopes;
    const capiConnectionLive = Boolean(
      meta.health?.tokenValid === true &&
      meta.health?.tokenAppMatches === true &&
      meta.health?.phoneBelongsToWaba === true,
    );
    if (
      !capiConnectionLive ||
      !scopes?.includes("whatsapp_business_management") ||
      !scopes.includes("whatsapp_business_manage_events")
    )
      return c.json({
        error: "a Meta ainda não confirmou os escopos whatsapp_business_management e whatsapp_business_manage_events",
        retryable: meta.retryable,
      }, 409);
    const capi = businessMessagingCapi({
      token: credentials.token,
      graphVersion: credentials.graphVersion,
    });
    const existing = await capi.getDataset(credentials.wabaId);
    if (!existing.ok)
      return c.json({ error: existing.detail, retryable: existing.retryable }, existing.retryable ? 503 : 409);
    const result = existing.datasetId
      ? existing
      : await capi.createDataset(credentials.wabaId);
    if (!result.ok)
      return c.json({ error: result.detail, retryable: result.retryable }, result.retryable ? 503 : 409);
    if (!result.datasetId)
      return c.json({ error: "Meta não retornou o Dataset associado" }, 502);
    await capiAccountsDb(c.env.DB).update(context.channel.accountId, {
      datasetId: result.datasetId,
      datasetVerifiedAt: new Date().toISOString(),
    });
    return c.json({ ok: true, datasetId: result.datasetId });
  })
  .get("/canary-candidates", async (c) => {
    const channelId = c.req.query("channelId") ?? null;
    const diagnostics = await capiDiagnostics(c.env, { channelId });
    if (!diagnostics.technicalPrerequisitesReady)
      return c.json({ error: diagnostics.message, diagnostics }, 409);
    return c.json({
      items: await conversionsDb(c.env.DB).listCanaryCandidates(20, diagnostics.wabaId ?? undefined),
    });
  })
  .post("/canary", async (c) => {
    const raw = await readJsonBody(c, 8_192);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = CanarySchema.safeParse(raw.value);
    if (!body.success)
      return c.json({ error: "confirme o teste e selecione uma conversa CTWA autorizada" }, 400);
    if (!(await conversationsDb(c.env.DB).get(body.data.conversationId)))
      return c.json({ error: "conversa não encontrada" }, 404);
    const channelId = c.req.query("channelId") ?? null;
    const accessRequirements = accessRequirementsFromBody(body.data);
    const diagnostics = await capiDiagnostics(c.env, { accessRequirements, channelId });
    if (
      !diagnostics.prerequisitesReady ||
      !diagnostics.dataset.id ||
      !diagnostics.wabaId
    ) return c.json({ error: diagnostics.message, diagnostics }, 409);

    const context = await capiContext(c.env, channelId);
    if (!context || context.channel.wabaId !== diagnostics.wabaId)
      return c.json({ error: "canal de conversão indisponível" }, 409);
    const previousCanaryId = context.config.canaryEventId;
    if (previousCanaryId) {
      const previous = await conversionsDb(c.env.DB).deliveryStatus(previousCanaryId);
      if (["pending", "sending", "temporary_failed", "accepted", "unknown"].includes(String(previous?.delivery_status)))
        return c.json({
          error: previous?.delivery_status === "accepted"
            ? "o evento controlado já foi aceito pela Meta"
            : "já existe um evento controlado em processamento",
          canary: previous,
        }, 409);
    }

    const requestKey = crypto.randomUUID();
    let created;
    try {
      created = await conversionsDb(c.env.DB).createEvent({
        conversationId: body.data.conversationId,
        datasetId: diagnostics.dataset.id,
        createdBy: "administrator:activation-canary",
        payload: {
          requestKey,
          attributionId: body.data.attributionId,
          eventName: "LeadSubmitted",
          businessObjectType: "lead",
          businessObjectId: `capi-canary-${requestKey}`,
        },
      });
    } catch (error) {
      return c.json({
        error: error instanceof Error ? error.message : "não foi possível criar o evento controlado",
      }, 400);
    }
    const eventId = String(created.item.id);
    await capiAccountsDb(c.env.DB).update(context.channel.accountId, {
      datasetId: diagnostics.dataset.id,
      marketingAccessConfirmed: true,
      operatingMode: accessRequirements.operatingMode,
      ownBusinessDataConfirmed: accessRequirements.ownBusinessDataConfirmed,
      manageEventsAdvancedAccessConfirmed: accessRequirements.manageEventsAdvancedAccessConfirmed,
      canaryEventId: eventId,
      canaryAcceptedAt: null,
      canaryDatasetId: diagnostics.dataset.id,
    });
    try {
      await c.env.CAPI_QUEUE.send({
        kind: "conversion_delivery",
        eventId,
      } satisfies ConversionQueueEvent);
    } catch {
      // A outbox e o ID do canário já estão confirmados; o cron recuperará.
    }
    return c.json({ ok: true, eventId, status: "pending" }, 202);
  })
  .put("/activation", async (c) => {
    const raw = await readJsonBody(c, 4_096);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = ActivationSchema.safeParse(raw.value);
    if (!body.success) return c.json({ error: "ativação inválida" }, 400);
    const channelId = c.req.query("channelId") ?? null;
    const context = await capiContext(c.env, channelId);
    if (!context) return c.json({ error: "canal de conversão indisponível" }, 409);
    if (!body.data.enabled) {
      await capiAccountsDb(c.env.DB).update(context.channel.accountId, { enabled: false });
      return c.json({ ok: true, enabled: false });
    }
    const accessRequirements = accessRequirementsFromBody(body.data);
    const diagnostics = await capiDiagnostics(c.env, { accessRequirements, channelId });
    if (
      diagnostics.permissions.whatsappBusinessManagement !== true ||
      diagnostics.permissions.whatsappBusinessManageEvents !== true ||
      diagnostics.dataset.status !== "found" ||
      !diagnostics.dataset.id ||
      !diagnostics.wabaId ||
      !diagnostics.canary.accepted ||
      !diagnostics.meta?.live
    ) return c.json({ error: diagnostics.message, diagnostics }, 409);
    await capiAccountsDb(c.env.DB).update(context.channel.accountId, {
      datasetId: diagnostics.dataset.id,
      datasetVerifiedAt: new Date().toISOString(),
      marketingAccessConfirmed: true,
      operatingMode: accessRequirements.operatingMode,
      ownBusinessDataConfirmed: accessRequirements.ownBusinessDataConfirmed,
      manageEventsAdvancedAccessConfirmed: accessRequirements.manageEventsAdvancedAccessConfirmed,
      enabled: true,
    });
    return c.json({ ok: true, enabled: true });
  })
  .get("/summary", async (c) => {
    const parsed = SummaryQuerySchema.safeParse(c.req.query("days") ?? 30);
    if (!parsed.success) return c.json({ error: "período inválido" }, 400);
    const context = await capiContext(c.env, c.req.query("channelId") ?? null);
    if (!context) return c.json({ error: "canal não encontrado" }, 404);
    return c.json(await conversionsDb(c.env.DB).summary(parsed.data, context.channel.wabaId));
  })
  .get("/reconciliation", async (c) => {
    const parsed = SummaryQuerySchema.safeParse(c.req.query("days") ?? 30);
    if (!parsed.success) return c.json({ error: "período inválido" }, 400);
    const context = await capiContext(c.env, c.req.query("channelId") ?? null);
    if (!context) return c.json({ error: "canal não encontrado" }, 404);
    return c.json(await reconciliationView(
      c.env,
      parsed.data,
      context.channel.accountId,
      context.channel.wabaId,
      context.config.adAccountId,
    ));
  })
  .put("/reconciliation/configuration", async (c) => {
    const raw = await readJsonBody(c, 2_048);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = ReconciliationConfigurationSchema.safeParse(raw.value);
    if (!body.success) return c.json({ error: "conta de anúncios inválida" }, 400);
    const context = await capiContext(c.env, c.req.query("channelId") ?? null);
    if (!context) return c.json({ error: "canal não encontrado" }, 404);
    const adAccountId = body.data.adAccountId.replace(/^act_/, "");
    await capiAccountsDb(c.env.DB).update(context.channel.accountId, { adAccountId });
    return c.json({ ok: true, adAccountId });
  })
  .post("/reconciliation/sync", async (c) => {
    const raw = await readJsonBody(c, 2_048);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = ReconciliationMutationSchema.safeParse(raw.value);
    if (!body.success) return c.json({ error: "confirmação obrigatória" }, 400);
    const context = await capiContext(c.env, c.req.query("channelId") ?? null);
    if (!context) return c.json({ error: "canal não encontrado" }, 404);
    const result = await reconcileMetaConversions(c.env, {
      trigger: "manual",
      force: true,
      channelId: context.channel.id,
    });
    if (result.status === "failed")
      return c.json({ error: result.detail || "sincronização com a Meta falhou", ...result }, 502);
    if (result.status === "skipped")
      return c.json({ error: result.detail || "sincronização não configurada", ...result }, 409);
    return c.json({ ok: true, ...result });
  })
  .get("/conversations/:id", async (c) => {
    const id = ConversationIdSchema.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "conversa inválida" }, 400);
    if (!(await conversationsDb(c.env.DB).get(id.data)))
      return c.json({ error: "conversa não encontrada" }, 404);
    const db = conversionsDb(c.env.DB);
    const [attributions, events] = await Promise.all([
      db.listAttributions(id.data),
      db.listEvents(id.data),
    ]);
    return c.json({ attributions, events });
  })
  .post("/conversations/:id/events", async (c) => {
    const id = ConversationIdSchema.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "conversa inválida" }, 400);
    if (!(await conversationsDb(c.env.DB).get(id.data)))
      return c.json({ error: "conversa não encontrada" }, 404);
    const raw = await readJsonBody(c, 16_384);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = ConversionEventInputSchema.safeParse(raw.value);
    if (!body.success)
      return c.json({ error: body.error.issues[0]?.message ?? "conversão inválida" }, 400);
    const attribution = await c.env.DB.prepare(
      `SELECT waba_id FROM conversation_attributions
       WHERE id=?1 AND conversation_id=?2`,
    ).bind(body.data.attributionId, id.data).first<{ waba_id: string }>();
    if (!attribution) return c.json({ error: "origem do anúncio não pertence a esta conversa" }, 400);
    const credentials = await getCredentialsForWaba(c.env, attribution.waba_id);
    const account = await c.env.DB.prepare(
      "SELECT id FROM whatsapp_accounts WHERE waba_id=?1",
    ).bind(attribution.waba_id).first<{ id: string }>();
    const config = account ? await capiAccountsDb(c.env.DB).get(account.id) : null;
    const datasetId = config?.datasetId ?? null;
    if (!config?.enabled || !datasetId || !credentials)
      return c.json({ error: "ative e verifique Conversões Meta para esta WABA antes de registrar eventos" }, 409);
    let created;
    try {
      created = await conversionsDb(c.env.DB).createEvent({
        conversationId: id.data,
        datasetId,
        createdBy: "administrator",
        payload: body.data,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "conversão inválida";
      return c.json({ error: message }, /idempotente|outra conversa|evento original|cancele/.test(message) ? 409 : 400);
    }
    let queued = false;
    if (created.created) {
      try {
        await c.env.CAPI_QUEUE.send({
          kind: "conversion_delivery",
          eventId: String(created.item.id),
        } satisfies ConversionQueueEvent);
        queued = true;
      } catch {
        // A outbox já está confirmada no D1; o cron fará o reenfileiramento.
      }
    }
    return c.json(
      { ...created, queued, recovery: queued || !created.created ? null : "cron" },
      created.created ? 201 : 200,
    );
  })
  .post("/conversations/:id/events/:eventId/cancel", async (c) => {
    const conversationId = ConversationIdSchema.safeParse(c.req.param("id"));
    const eventId = EventIdSchema.safeParse(c.req.param("eventId"));
    if (!conversationId.success || !eventId.success)
      return c.json({ error: "conversa ou conversão inválida" }, 400);
    const raw = await readJsonBody(c, 4_096);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = CancelEventSchema.safeParse(raw.value);
    if (!body.success)
      return c.json({ error: "confirmação e motivo são obrigatórios" }, 400);
    try {
      const result = await conversionsDb(c.env.DB).cancelEvent({
        conversationId: conversationId.data,
        eventId: eventId.data,
        reason: body.data.reason,
      });
      return c.json({ ok: true, ...result });
    } catch (error) {
      const message = error instanceof Error ? error.message : "não foi possível cancelar";
      return c.json({ error: message }, /não encontrada/.test(message) ? 404 : 409);
    }
  });
