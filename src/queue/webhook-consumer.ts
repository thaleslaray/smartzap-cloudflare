import { campaignContactsDb } from "../db/campaign-contacts";
import { statusEventsDb, type WebhookEventRecord } from "../db/status-events";
import { pricingDb } from "../db/pricing";
import { contactsDb } from "../db/contacts";
import { settingsDb } from "../db/settings";
import { templatesDb } from "../db/templates";
import { broadcastToHub } from "../api/realtime";
import type { MetaWebhookEvent } from "../api/webhook";
import { sanitizeMetaDetail } from "../whatsapp/client";
import { conversationsDb } from "../db/conversations";
import { conversionsDb } from "../db/conversions";
import { normalizePhone } from "../domain/phone";
import { countryFromE164 } from "../domain/pricing";
import { conversationSendsDb } from "../db/conversation-sends";
import {
  automationDebounceSeconds,
  type AutomationEvent,
} from "../ai/automation";
import {
  getCredentials,
  getCredentialsForPhoneNumber,
  getCredentialsForWaba,
} from "../whatsapp/credentials";
import { whatsappClient } from "../whatsapp/client";
import {
  applyFlowMappingToContact,
  buildFlowConfirmation,
  flowFieldCatalog,
} from "../domain/flow-response";
import { reconcileSetupMessageDelivery } from "../setup/delivery";
import { whatsappChannelsDb } from "../db/whatsapp-channels";

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256Bytes(value: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", value);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function persistInboundMedia(
  env: Env,
  phoneNumberId: string,
  wabaId: string,
  conversationId: string,
  messageId: string,
  content?: Record<string, unknown>,
) {
  const mediaId = typeof content?.mediaId === "string" ? content.mediaId : null;
  if (!mediaId || !/^\d{1,512}$/.test(mediaId)) return;
  const existing = await env.DB.prepare(
    "SELECT message_id FROM conversation_media WHERE message_id = ?1",
  )
    .bind(messageId)
    .first();
  if (existing) return;
  const credentials = await getCredentialsForPhoneNumber(env, phoneNumberId, wabaId);
  if (!credentials)
    throw new Error("credenciais Meta ausentes para persistir mídia inbound");
  const media = await whatsappClient(credentials).downloadMedia(mediaId);
  const checksum = await sha256Bytes(media.bytes);
  const r2Key = `inbox-media/${conversationId}/${messageId}`;
  await env.MEDIA.put(r2Key, media.bytes, {
    httpMetadata: { contentType: media.contentType },
  });
  await env.DB.prepare(
    `INSERT OR IGNORE INTO conversation_media (message_id, conversation_id, r2_key, mime_type, byte_size, checksum)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
  )
    .bind(
      messageId,
      conversationId,
      r2Key,
      media.contentType.slice(0, 255),
      media.contentLength,
      checksum,
    )
    .run();
}

async function persistFlowSubmission(
  env: Env,
  phoneNumberId: string,
  wabaId: string,
  message: Extract<MetaWebhookEvent, { kind: "inbound_message" }>["message"],
  contactId: string,
) {
  const response = message.content?.flowResponse;
  if (!response || typeof response !== "object" || Array.isArray(response)) return;
  const values = response as Record<string, unknown>;
  const messagePhone = message.phone ?? (
    !message.userId && /^\d{5,32}$/.test(message.from) ? message.from : undefined
  );
  const senderIdentifier = messagePhone ? `+${messagePhone}` : `bsuid:${message.userId}`;
  const flowToken = typeof values.flow_token === "string" ? values.flow_token : null;
  const tokenMetaId = flowToken?.match(/^smartzap:(\d{6,25})(?::|$)/)?.[1] ?? null;
  const flowId =
    typeof values.flow_id === "string" && /^\d{6,25}$/.test(values.flow_id)
      ? values.flow_id
      : tokenMetaId;
  const local = flowId
    ? await env.DB.prepare(
        "SELECT id,mapping_json,definition_json FROM flows WHERE meta_id=?1 LIMIT 1",
      )
        .bind(flowId)
        .first<{ id: string; mapping_json: string; definition_json: string }>()
    : null;
  const existing = await env.DB.prepare(
    "SELECT id FROM flow_submissions WHERE message_id=?1 OR (?2 IS NOT NULL AND flow_token=?2) LIMIT 1",
  )
    .bind(message.id, flowToken)
    .first<{ id: string }>();
  let submissionId: string;
  if (existing) {
    submissionId = existing.id;
    await env.DB.prepare(
      `UPDATE flow_submissions SET message_id=?2,flow_local_id=COALESCE(flow_local_id,?3),
       meta_flow_id=COALESCE(meta_flow_id,?4),flow_token=COALESCE(flow_token,?5),
       contact_id=?6,from_phone=?7,response_json=?8,status='completed',
       message_timestamp=?9,completed_at=datetime('now'),updated_at=datetime('now') WHERE id=?1`,
    )
      .bind(
        existing.id,
        message.id,
        local?.id ?? null,
        flowId,
        flowToken,
        contactId,
        senderIdentifier,
        JSON.stringify(values),
        new Date(Number(message.timestamp) * 1000).toISOString(),
      )
      .run();
  } else {
    submissionId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO flow_submissions
       (id,message_id,flow_local_id,meta_flow_id,flow_token,contact_id,from_phone,response_json,status,message_timestamp,completed_at)
       VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'completed',?9,datetime('now'))`,
    )
      .bind(
        submissionId,
        message.id,
        local?.id ?? null,
        flowId,
        flowToken,
        contactId,
        senderIdentifier,
        JSON.stringify(values),
        new Date(Number(message.timestamp) * 1000).toISOString(),
      )
      .run();
  }

  if (!local) return;
  const definition = JSON.parse(local.definition_json || "{}") as Record<string, unknown>;
  const mapped = await applyFlowMappingToContact({
    db: env.DB,
    contactId,
    response: values,
    mapping: JSON.parse(local.mapping_json || "{}"),
  });
  if (mapped) {
    await env.DB.prepare(
      `UPDATE flow_submissions SET mapped_data_json=?2,mapped_at=datetime('now'),
       updated_at=datetime('now') WHERE id=?1`,
    )
      .bind(submissionId, JSON.stringify(mapped))
      .run();
  }

  const catalog = flowFieldCatalog(definition);
  const confirmation = buildFlowConfirmation({
    response: values,
    confirmation: definition.confirmation,
    fieldLabels: catalog.labels,
    optionLabels: catalog.options,
  });
  if (!confirmation) {
    await env.DB.prepare(
      `UPDATE flow_submissions SET confirmation_status='disabled',updated_at=datetime('now')
       WHERE id=?1 AND confirmation_status IS NULL`,
    )
      .bind(submissionId)
      .run();
    return;
  }
  const claim = await env.DB.prepare(
    `UPDATE flow_submissions SET confirmation_status='sending',updated_at=datetime('now')
     WHERE id=?1 AND confirmation_status IS NULL`,
  )
    .bind(submissionId)
    .run();
  if (claim.meta.changes !== 1) return;
  const credentials = await getCredentialsForPhoneNumber(env, phoneNumberId, wabaId);
  if (!credentials) {
    await env.DB.prepare(
      "UPDATE flow_submissions SET confirmation_status='rejected',updated_at=datetime('now') WHERE id=?1",
    )
      .bind(submissionId)
      .run();
    return;
  }
  const opaqueId = crypto.randomUUID();
  const sent = await whatsappClient(credentials).sendText(
    messagePhone ? `+${messagePhone}` : { userId: message.userId! },
    confirmation,
    opaqueId,
  );
  await env.DB.prepare(
    `UPDATE flow_submissions SET confirmation_status=?2,confirmation_message_id=?3,
     updated_at=datetime('now') WHERE id=?1`,
  )
    .bind(
      submissionId,
      sent.ok ? "sent" : sent.ambiguous ? "ambiguous" : "rejected",
      sent.ok ? sent.messageId : null,
    )
    .run();
}

function firstStatusError(
  event: Extract<MetaWebhookEvent, { kind: "status" }>,
) {
  const error = event.status.errors?.[0];
  if (!error) return null;
  return {
    code: String(error.code),
    detail: sanitizeMetaDetail(
      error.error_data?.details ?? error.message ?? error.title,
    ),
    fbtraceId: error.fbtrace_id ?? null,
  };
}

function operationalTemplateStatus(event: string): string {
  if (["APPROVED", "REINSTATED", "UNARCHIVED"].includes(event))
    return "APPROVED";
  return event;
}

async function syncTemplatesAuthoritatively(env: Env, wabaId: string) {
  const credentials = await getCredentialsForWaba(env, wabaId);
  if (!credentials?.wabaId || credentials.wabaId !== wabaId)
    throw new Error("WABA do webhook não corresponde às credenciais configuradas");
  const templates = await whatsappClient(credentials).fetchTemplates(wabaId);
  await templatesDb(env.DB).replaceFromMeta(templates, credentials.accountId);
  return templates.length;
}

async function hasStoredTemplate(
  env: Env,
  input: { accountId?: string; metaId?: string; name?: string; language?: string },
) {
  const row = await env.DB.prepare(
    `SELECT 1 AS found FROM templates
     WHERE (?4 IS NULL OR account_id=?4)
       AND ((?1 IS NOT NULL AND meta_id=?1)
        OR (?2 IS NOT NULL AND name=?2 AND (?3 IS NULL OR language=?3)))
     LIMIT 1`,
  ).bind(
    input.metaId ?? null,
    input.name ?? null,
    input.language ?? null,
    input.accountId ?? null,
  ).first<{ found: number }>();
  return row?.found === 1;
}

async function recordFor(event: MetaWebhookEvent): Promise<WebhookEventRecord> {
  if (event.kind === "status") {
    const error = firstStatusError(event);
    return {
      event_kind: "message_status",
      event_key: await sha256(
        [
          event.wabaId,
          event.phoneNumberId,
          event.status.id,
          event.status.status,
        ].join(":"),
      ),
      waba_id: event.wabaId,
      phone_number_id: event.phoneNumberId,
      message_id: event.status.id,
      status: event.status.status,
      error_code: error?.code,
      error_detail: error?.detail,
      fbtrace_id: error?.fbtraceId,
      pricing_model: event.status.pricing?.pricing_model ?? null,
      pricing_type: event.status.pricing?.type ?? null,
      pricing_category: event.status.pricing?.category ?? null,
      pricing_billable: event.status.pricing?.billable ?? null,
      provider_timestamp: Number(event.status.timestamp),
      // Sem recipient_id/wa_id: apenas dados técnicos mínimos e já redigidos.
      raw: JSON.stringify({
        timestamp: event.status.timestamp,
        errors: error
          ? [{ code: error.code, detail: error.detail }]
          : undefined,
      }),
    };
  }
  if (event.kind === "inbound_message") {
    return {
      event_kind: "inbound_message",
      event_key: await sha256(
        [event.wabaId, event.phoneNumberId, event.message.id, "inbound"].join(
          ":",
        ),
      ),
      waba_id: event.wabaId,
      phone_number_id: event.phoneNumberId,
      message_id: event.message.id,
      status: "inbound_received",
      // Conteúdo e identidade ficam somente nas tabelas da inbox, com retenção
      // própria. O log técnico guarda apenas tipo e timestamp.
      raw: JSON.stringify({
        type: event.message.type,
        timestamp: event.message.timestamp,
      }),
    };
  }
  if (event.kind === "message_echo") {
    return {
      event_kind: "smb_message_echo",
      event_key: await sha256([event.wabaId, event.phoneNumberId, event.message.id, "echo"].join(":")),
      waba_id: event.wabaId,
      phone_number_id: event.phoneNumberId,
      message_id: event.message.id,
      status: "echo_received",
      raw: JSON.stringify({ type: event.message.type, timestamp: event.message.timestamp }),
    };
  }
  if (event.kind === "message_mutation") {
    return {
      event_kind: `message_${event.mutation.action}`,
      event_key: await sha256([
        event.wabaId, event.phoneNumberId, event.mutation.id,
        event.mutation.originalMessageId, event.mutation.action,
      ].join(":")),
      waba_id: event.wabaId,
      phone_number_id: event.phoneNumberId,
      message_id: event.mutation.originalMessageId,
      status: `message_${event.mutation.action}`,
      raw: JSON.stringify({
        event_id: event.mutation.id,
        action: event.mutation.action,
        direction: event.mutation.direction,
        timestamp: event.mutation.timestamp,
        type: event.mutation.messageType ?? null,
      }),
    };
  }
  if (event.kind === "history_message") {
    return {
      event_kind: "history_message",
      event_key: await sha256([event.wabaId, event.phoneNumberId, event.message.id, "history"].join(":")),
      waba_id: event.wabaId,
      phone_number_id: event.phoneNumberId,
      message_id: event.message.id,
      status: event.message.historyStatus
        ? `history_${event.message.historyStatus.toLowerCase()}`
        : "history_imported",
      raw: JSON.stringify({
        type: event.message.type,
        direction: event.message.direction,
        phase: event.phase,
        chunk_order: event.chunkOrder,
        progress: event.progress,
      }),
    };
  }
  if (event.kind === "history_progress") {
    const detail = event.error ? sanitizeMetaDetail(
      event.error.error_data?.details ?? event.error.message ?? event.error.title,
    ) : null;
    return {
      event_kind: "history_progress",
      event_key: await sha256([
        event.wabaId, event.phoneNumberId, String(event.phase ?? "error"),
        String(event.chunkOrder ?? ""), String(event.progress ?? ""),
        String(event.error?.code ?? ""), detail ?? "",
      ].join(":")),
      waba_id: event.wabaId,
      phone_number_id: event.phoneNumberId,
      message_id: null,
      status: event.error ? "history_failed" : event.progress === 100 ? "history_complete" : "history_syncing",
      error_code: event.error ? String(event.error.code) : null,
      error_detail: detail,
      fbtrace_id: event.error?.fbtrace_id ?? null,
      raw: JSON.stringify(event.error ? { code: event.error.code, detail } : {
        phase: event.phase, chunk_order: event.chunkOrder, progress: event.progress,
      }),
    };
  }
  if (event.kind === "contact_sync") {
    return {
      event_kind: "smb_app_state_sync",
      event_key: await sha256([
        event.wabaId,
        event.phoneNumberId,
        event.item.contact.phone_number.replace(/^\+/, ""),
        event.item.action,
        event.item.metadata.timestamp,
      ].join(":")),
      waba_id: event.wabaId,
      phone_number_id: event.phoneNumberId,
      message_id: null,
      status: `contact_sync_${event.item.action}`,
      raw: JSON.stringify({
        type: event.item.type,
        action: event.item.action,
        timestamp: event.item.metadata.timestamp,
      }),
    };
  }
  if (event.kind === "user_preference") {
    return {
      event_kind: "user_preference",
      event_key: await sha256(
        [
          event.wabaId,
          event.phoneNumberId,
          event.preference.user_id ?? event.preference.wa_id ?? "",
          event.preference.value,
          String(event.preference.timestamp),
        ].join(":"),
      ),
      waba_id: event.wabaId,
      phone_number_id: event.phoneNumberId,
      message_id: null,
      status: `user_preference_${event.preference.value}`,
      raw: JSON.stringify({
        category: event.preference.category,
        value: event.preference.value,
        timestamp: event.preference.timestamp,
      }),
    };
  }
  if (event.kind === "platform_error") {
    const detail = sanitizeMetaDetail(
      event.error.error_data?.details ??
        event.error.message ??
        event.error.title,
    );
    return {
      event_kind: "platform_error",
      event_key: await sha256(
        [
          event.wabaId,
          event.phoneNumberId,
          event.scope,
          event.referenceId ?? "",
          String(event.error.code),
          detail,
        ].join(":"),
      ),
      waba_id: event.wabaId,
      phone_number_id: event.phoneNumberId,
      message_id: event.referenceId ?? null,
      status: "platform_error",
      error_code: String(event.error.code),
      error_detail: detail,
      fbtrace_id: event.error.fbtrace_id ?? null,
      raw: JSON.stringify({
        scope: event.scope,
        code: event.error.code,
        detail,
      }),
    };
  }
  if (event.kind === "platform_event") {
    return {
      event_kind: event.field,
      event_key: await sha256([event.wabaId, event.field, JSON.stringify(event.summary)].join(":")),
      waba_id: event.wabaId,
      phone_number_id: null,
      message_id: null,
      status: `platform_${event.field}`,
      raw: JSON.stringify(event.summary),
    }
  }
  return {
    event_kind: "template_status",
    event_key: await sha256(
      [
        event.wabaId,
        String(event.template.message_template_id),
        event.template.event,
        String(event.timestamp ?? 0),
        event.template.reason ?? "",
        event.template.other_info?.title ?? "",
      ].join(":"),
    ),
    waba_id: event.wabaId,
    phone_number_id: null,
    message_id: null,
    status: `template_${event.template.event.toLowerCase()}`,
    raw: JSON.stringify({
      template_id: String(event.template.message_template_id),
      name: event.template.message_template_name,
      language: event.template.message_template_language,
      event: event.template.event,
      reason: event.template.reason ?? null,
    }),
  };
}

export async function handleWebhookBatch(
  events: MetaWebhookEvent[],
  env: Env,
): Promise<void> {
  if (!events.length) return;
  const eventRecords = await Promise.all(events.map(recordFor));
  const channels = whatsappChannelsDb(env.DB);
  for (const record of eventRecords) {
    if (!record.phone_number_id) continue;
    record.channel_id = (await channels.getByPhoneNumberId(record.phone_number_id))?.id ?? null;
  }
  const statusInbox = statusEventsDb(env.DB);
  await statusInbox.insertMany(eventRecords);
  const setupMessageId = await settingsDb(env.DB).get("setup_test_message_id");

  // O assistente de instalação acompanha os callbacks pela própria Queue. Isso
  // evita deixar o gate pendente até alguém abrir a tela e consultar o status.
  const setupCandidateIds = new Set(
    events
      .filter((event): event is Extract<MetaWebhookEvent, { kind: "status" }> => event.kind === "status")
      .map((event) => event.status.id),
  );
  for (const messageId of setupCandidateIds)
    await reconcileSetupMessageDelivery(env.DB, messageId);

  const changedCampaigns = new Set<string>();
  let contactsChanged = false;
  let templatesChanged = false;
  const changedConversations = new Set<string>();

  for (const [eventIndex, event] of events.entries()) {
    const eventRecord = eventRecords[eventIndex];
    if (
      (event.kind === "platform_event" || event.kind === "template_status") &&
      ["applied", "ignored"].includes(
        (await statusInbox.applyState(eventRecord.event_key)) ?? "",
      )
    ) continue;
    if (event.kind === "platform_error") continue;
    if (event.kind === "platform_event") {
      if (
        event.field === "account_update" &&
        event.summary.event === "VOLUME_BASED_PRICING_TIER_UPDATE"
      ) {
        const updateTime = Number(event.summary.tier_update_time);
        if (
          Number.isFinite(updateTime) &&
          typeof event.summary.region === "string" &&
          typeof event.summary.pricing_category === "string" &&
          typeof event.summary.effective_month === "string" &&
          typeof event.summary.tier === "string"
        ) {
          const [tierFromRaw, tierToRaw] = event.summary.tier.split(":");
          await pricingDb(env.DB).upsertTier({
            wabaId: event.wabaId,
            region: event.summary.region,
            category: event.summary.pricing_category,
            effectiveMonth: event.summary.effective_month,
            tier: event.summary.tier,
            tierFrom: Number.isFinite(Number(tierFromRaw)) ? Number(tierFromRaw) : null,
            tierTo: Number.isFinite(Number(tierToRaw)) ? Number(tierToRaw) : null,
            tierUpdateTime: updateTime,
            eventKey: eventRecord.event_key,
          });
        }
      } else if (
        event.field === "account_update" &&
        ["PARTNER_REMOVED", "ACCOUNT_OFFBOARDED", "ACCOUNT_RECONNECTED"].includes(
          String(event.summary.event ?? ""),
        )
      ) {
        const lifecycleEvent = String(event.summary.event);
        const channels = (await whatsappChannelsDb(env.DB).listByWabaId(event.wabaId))
          .filter((channel) =>
            channel.connectionMode === "coexistence" && channel.status !== "offboarded");
        const affectedPhone = typeof event.summary.phone_number === "string"
          ? event.summary.phone_number.replace(/\D/g, "") : null;
        const affected = lifecycleEvent === "PARTNER_REMOVED"
          ? channels.filter((channel) =>
            affectedPhone && channel.displayPhoneNumber?.replace(/\D/g, "") === affectedPhone)
          : channels;
        const detail = lifecycleEvent === "PARTNER_REMOVED"
          ? sanitizeMetaDetail([
            event.summary.disconnection_reason,
            event.summary.disconnection_initiated_by
              ? `iniciado por ${event.summary.disconnection_initiated_by}` : null,
          ].filter(Boolean).join("; ")) || "Parceiro removido na Meta"
          : lifecycleEvent === "ACCOUNT_OFFBOARDED"
            ? "Conta Coexistence desconectada na Meta"
            : null;
        for (const channel of affected) {
          await env.DB.prepare(
            `UPDATE whatsapp_channels SET
               status=?2,
               offboarded_at=CASE WHEN ?3='ACCOUNT_OFFBOARDED' THEN datetime('now')
                 WHEN ?3='ACCOUNT_RECONNECTED' THEN NULL ELSE offboarded_at END,
               reconnected_at=CASE WHEN ?3='ACCOUNT_RECONNECTED' THEN datetime('now')
                 ELSE reconnected_at END,
               last_error=?4,updated_at=datetime('now')
             WHERE id=?1`,
          ).bind(
            channel.id,
            lifecycleEvent === "ACCOUNT_RECONNECTED" ? "active" : "disconnected",
            lifecycleEvent,
            detail,
          ).run();
        }
      } else if (event.field === "phone_number_name_update") {
        const decision = String(event.summary.decision ?? "").toUpperCase();
        const displayName = typeof event.summary.requested_verified_name === "string"
          ? event.summary.requested_verified_name.trim()
          : "";
        if (decision === "APPROVED" && displayName) {
          const channels = (await whatsappChannelsDb(env.DB).listByWabaId(event.wabaId))
            .filter((channel) => channel.status !== "offboarded");
          const observedPhone = String(event.summary.display_phone_number ?? "")
            .replace(/\D/g, "");
          const matching = observedPhone
            ? channels.filter((channel) =>
              channel.phoneNumberId === observedPhone ||
              channel.displayPhoneNumber?.replace(/\D/g, "") === observedPhone)
            : [];
          const channel = matching.length === 1
            ? matching[0]
            : matching.length === 0 && channels.length === 1
              ? channels[0]
              : null;
          if (channel) {
            await whatsappChannelsDb(env.DB).recordDisplayNameObservation(
              channel.id,
              displayName,
            );
          }
        }
      } else if (event.field === "phone_number_quality_update") {
        // O preflight antes do disparo continua sendo a fonte autoritativa. O
        // webhook registra a mudança assim que a Meta a anuncia para que a UI e
        // a operação tenham evidência mesmo antes da próxima campanha.
        const limit = String(
          event.summary.max_daily_conversations_per_business ??
          event.summary.current_limit ?? "",
        ).toUpperCase();
        if (
          event.summary.event === "THROUGHPUT_UPGRADE" ||
          limit === "TIER_UNLIMITED"
        ) {
          const channels = (await whatsappChannelsDb(env.DB).listByWabaId(event.wabaId))
            .filter((channel) => channel.status === "active");
          const observedPhone = String(
            event.summary.display_phone_number ?? event.summary.phone_number ?? "",
          ).replace(/\D/g, "");
          const matching = observedPhone
            ? channels.filter((channel) =>
              channel.phoneNumberId === observedPhone ||
              channel.displayPhoneNumber?.replace(/\D/g, "") === observedPhone)
            : [];
          const channel = matching.length === 1
            ? matching[0]
            : matching.length === 0 && channels.length === 1
              ? channels[0]
              : null;
          if (channel) {
            const quality = String(event.summary.quality_score ?? "").toUpperCase();
            await whatsappChannelsDb(env.DB).recordThroughputObservation(channel.id, {
              messagingLimit: limit || null,
              throughputMps: 1000,
              qualityRating: ["GREEN", "YELLOW", "RED", "UNKNOWN"].includes(quality)
                ? quality
                : null,
            });
          }
        }
      } else if (event.field === "message_template_quality_update") {
        const accountId = (await getCredentialsForWaba(env, event.wabaId))?.accountId;
        const templateId = String(event.summary.message_template_id ?? "");
        const score = String(event.summary.new_quality_score ?? "").toUpperCase();
        const eventAt = Number(event.summary.webhook_timestamp);
        if (
          templateId &&
          ["GREEN", "YELLOW", "RED", "UNKNOWN"].includes(score) &&
          Number.isSafeInteger(eventAt) && eventAt >= 0
        ) {
          let changed = await templatesDb(env.DB).setQualityFromWebhook({
            accountId,
            metaId: templateId,
            name: typeof event.summary.message_template_name === "string"
              ? event.summary.message_template_name
              : undefined,
            language: typeof event.summary.message_template_language === "string"
              ? event.summary.message_template_language.replace("-", "_")
              : undefined,
            score,
            eventAt,
          });
          if (!changed && !await hasStoredTemplate(env, {
            accountId,
            metaId: templateId,
            name: typeof event.summary.message_template_name === "string"
              ? event.summary.message_template_name
              : undefined,
            language: typeof event.summary.message_template_language === "string"
              ? event.summary.message_template_language.replace("-", "_")
              : undefined,
          })) {
            await syncTemplatesAuthoritatively(env, event.wabaId);
            changed = 1;
          }
          templatesChanged ||= changed > 0;
        }
      } else if (event.field === "message_template_components_update") {
        await syncTemplatesAuthoritatively(env, event.wabaId);
        templatesChanged = true;
      } else if (event.field === "template_category_update") {
        const accountId = (await getCredentialsForWaba(env, event.wabaId))?.accountId;
        const templateId = String(event.summary.message_template_id ?? event.summary.id ?? "");
        const newCategory = String(event.summary.new_category ?? "").toUpperCase();
        const correctCategory = String(event.summary.correct_category ?? "").toUpperCase();
        const previousCategory = String(event.summary.previous_category ?? "").toUpperCase();
        const eventAt = Number(event.summary.webhook_timestamp);
        const effectiveAt = Number(event.summary.category_update_timestamp);
        const pending = Boolean(
          correctCategory && Number.isSafeInteger(effectiveAt) && effectiveAt >= 0,
        );
        const targetCategory = pending ? correctCategory : newCategory;
        if (
          templateId &&
          ["MARKETING", "UTILITY", "AUTHENTICATION"].includes(targetCategory) &&
          Number.isSafeInteger(eventAt) && eventAt >= 0 &&
          (pending || ["MARKETING", "UTILITY", "AUTHENTICATION"].includes(previousCategory))
        ) {
          const template = await env.DB.prepare(
            `SELECT name,language,category,pending_category FROM templates
             WHERE meta_id=?1 AND (?2 IS NULL OR account_id=?2) LIMIT 1`,
          ).bind(templateId, accountId ?? null).first<{
            name: string;
            language: string;
            category: string;
            pending_category: string | null;
          }>();
          const changed = await templatesDb(env.DB).setCategoryFromWebhook({
            accountId,
            metaId: templateId,
            currentCategory: pending ? newCategory : undefined,
            newCategory: targetCategory,
            pending,
            effectiveAt: pending ? effectiveAt : undefined,
            eventAt,
          });
          if (template && changed > 0 && (
            template.category !== targetCategory ||
            template.pending_category !== (pending ? targetCategory : null)
          )) {
            await env.DB.batch([
              env.DB.prepare(
                `INSERT INTO campaign_cost_snapshots
                 (id,campaign_id,state,amount,currency,breakdown_json,assumptions_json,source)
                 SELECT lower(hex(randomblob(16))),c.id,'unavailable',NULL,NULL,'[]',?4,?5
                 FROM campaigns c
                 WHERE c.template_name=?1 AND c.template_language=?2
                   AND (?3 IS NULL OR c.channel_id IN (
                     SELECT id FROM whatsapp_channels WHERE account_id=?3
                   ))
                   AND c.status IN ('draft','scheduled')
                   AND NOT EXISTS (
                     SELECT 1 FROM campaign_cost_snapshots s
                     WHERE s.campaign_id=c.id AND s.source=?5
                   )`,
              ).bind(
                template.name,
                template.language,
                accountId ?? null,
                JSON.stringify([
                  pending
                    ? `Categoria será alterada pela Meta para ${targetCategory}; recalcule a estimativa`
                    : `Categoria efetiva alterada pela Meta para ${targetCategory}; recalcule a estimativa`,
                ]),
                `template_category_webhook:${eventRecord.event_key}`,
              ),
            ]);
          }
          templatesChanged ||= changed > 0;
        }
      } else if (event.field === "flows") {
        const flowId = String(event.summary.flow_id ?? event.summary.id ?? "");
        const metaStatus = String(event.summary.status ?? "").toUpperCase();
        if (flowId) {
          const localStatus = metaStatus === "PUBLISHED"
            ? "PUBLISHED"
            : metaStatus === "DRAFT"
              ? "DRAFT"
              : ["BLOCKED", "THROTTLED", "DEPRECATED"].includes(metaStatus)
                ? "ACTION_REQUIRED"
                : "IN_REVIEW";
          await env.DB.prepare(
            `UPDATE flows SET meta_status=COALESCE(NULLIF(?2,''),meta_status),
             status=CASE WHEN ?2='' THEN status ELSE ?3 END,
             meta_health_json=?4,meta_last_checked_at=datetime('now'),
             updated_at=datetime('now') WHERE meta_id=?1`,
          ).bind(flowId, metaStatus, localStatus, JSON.stringify(event.summary)).run();
        }
      }
      await statusInbox.markIgnored(eventRecord.event_key);
      continue;
    }
    if (event.kind === "inbound_message") {
      const rawPhone = event.message.phone ?? (
        !event.message.userId && /^\d{5,32}$/.test(event.message.from)
          ? event.message.from
          : undefined
      );
      const phone = rawPhone
        ? normalizePhone(`+${rawPhone}`)
        : null;
      if (rawPhone && !phone)
        throw new Error("Meta enviou telefone inbound inválido");
      if (!phone && !event.message.userId)
        throw new Error("Meta enviou mensagem inbound sem telefone nem BSUID");
      const contact = await contactsDb(env.DB).ensureInboundContact({
        ...(phone ? { phone } : {}),
        waId: rawPhone,
        userId: event.message.userId,
        parentUserId: event.message.parentUserId,
        username: event.message.username,
        profileName: event.message.profileName,
      });
      contactsChanged = true;
      const ingested = await conversationsDb(env.DB).ingestInbound(contact, {
        id: event.message.id,
        phoneNumberId: event.phoneNumberId,
        channelId: eventRecord.channel_id ?? undefined,
        messageType: event.message.type,
        textBody: event.message.textBody,
        content: event.message.content,
        timestamp: Number(event.message.timestamp),
      });
      changedConversations.add(ingested.conversationId);
      if (event.message.referral) {
        await conversionsDb(env.DB).upsertAttribution({
          conversationId: ingested.conversationId,
          wabaId: event.wabaId,
          phoneNumberId: event.phoneNumberId,
          sourceMessageId: event.message.id,
          ctwaClid: event.message.referral.ctwaClid,
          sourceId: event.message.referral.sourceId,
          sourceType: event.message.referral.sourceType,
          sourceUrl: event.message.referral.sourceUrl,
          occurredAt: Number(event.message.timestamp),
        });
      }
      await persistFlowSubmission(
        env,
        event.phoneNumberId,
        event.wabaId,
        event.message,
        contact.id,
      );
      // A mídia é retomável independentemente da deduplicação da mensagem: se
      // o download/R2 falhar, a Queue repete o evento, ingestInbound não duplica
      // a conversa e esta etapa tenta completar apenas o artefato ausente.
      if (
        ["image", "video", "audio", "document", "sticker"].includes(
          event.message.type,
        )
      )
        await persistInboundMedia(
          env,
          event.phoneNumberId,
          event.wabaId,
          ingested.conversationId,
          event.message.id,
          event.message.content,
        );
      if (
        ingested.inserted &&
        event.message.textBody?.trim() &&
        env.INBOX_AUTOMATION_ENABLED === "true"
      ) {
        await env.AUTOMATION_QUEUE.send(
          {
            kind: "inbound_automation",
            conversationId: ingested.conversationId,
            sourceMessageId: event.message.id,
          } satisfies AutomationEvent,
          {
            delaySeconds: await automationDebounceSeconds(
              env.DB,
              ingested.conversationId,
            ),
          },
        );
      }
      continue;
    }
    if (event.kind === "message_echo") {
      const channel = await whatsappChannelsDb(env.DB).getByPhoneNumberId(event.phoneNumberId);
      if (!channel || channel.wabaId !== event.wabaId || channel.status !== "active"
        || channel.connectionMode !== "coexistence") {
        await statusInbox.markIgnored(eventRecord.event_key);
        continue;
      }
      const phone = normalizePhone(`+${event.message.to}`);
      if (!phone) throw new Error("Meta enviou destinatário inválido no eco SMB");
      const contact = await contactsDb(env.DB).ensureInboundContact({
        phone,
        waId: event.message.to,
      });
      contactsChanged = true;
      const ingested = await conversationsDb(env.DB).ingestOutboundEcho(contact, {
        id: event.message.id,
        phoneNumberId: event.phoneNumberId,
        channelId: channel.id,
        messageType: event.message.type,
        textBody: event.message.textBody,
        content: event.message.content,
        timestamp: Number(event.message.timestamp),
      });
      changedConversations.add(ingested.conversationId);
      continue;
    }
    if (event.kind === "message_mutation") {
      if (["applied", "ignored"].includes(
        (await statusInbox.applyState(eventRecord.event_key)) ?? "",
      )) continue;
      const channel = await whatsappChannelsDb(env.DB).getByPhoneNumberId(event.phoneNumberId);
      if (!channel || channel.wabaId !== event.wabaId || channel.status !== "active"
        || channel.connectionMode !== "coexistence") {
        await statusInbox.markIgnored(eventRecord.event_key);
        continue;
      }
      const mutation = await conversationsDb(env.DB).applyMessageMutation({
        originalMessageId: event.mutation.originalMessageId,
        channelId: channel.id,
        direction: event.mutation.direction,
        action: event.mutation.action,
        timestamp: Number(event.mutation.timestamp),
        messageType: event.mutation.messageType,
        textBody: event.mutation.textBody,
        content: event.mutation.content,
      });
      if (mutation?.changed) changedConversations.add(mutation.conversationId);
      await statusInbox.markIgnored(eventRecord.event_key);
      continue;
    }
    if (event.kind === "history_progress") {
      const channel = await whatsappChannelsDb(env.DB).getByPhoneNumberId(event.phoneNumberId);
      if (!channel || channel.wabaId !== event.wabaId || channel.status !== "active"
        || channel.connectionMode !== "coexistence") {
        await statusInbox.markIgnored(eventRecord.event_key);
        continue;
      }
      await env.DB.prepare(
        `UPDATE whatsapp_channels SET history_sync_status=?2,last_error=?3,
         updated_at=datetime('now') WHERE id=?1`,
      ).bind(
        channel.id,
        event.error ? "failed" : event.progress === 100 ? "complete" : "syncing",
        event.error ? `${event.error.code}: ${sanitizeMetaDetail(
          event.error.error_data?.details ?? event.error.message ?? event.error.title,
        ) ?? 'Falha na sincronização do histórico'}`.slice(0, 1000) : null,
      ).run();
      continue;
    }
    if (event.kind === "history_message") {
      const channel = await whatsappChannelsDb(env.DB).getByPhoneNumberId(event.phoneNumberId);
      if (!channel || channel.wabaId !== event.wabaId || channel.status !== "active"
        || channel.connectionMode !== "coexistence") {
        await statusInbox.markIgnored(eventRecord.event_key);
        continue;
      }
      const phone = normalizePhone(`+${event.message.contactPhone}`);
      if (!phone) throw new Error("Meta enviou contato inválido no histórico SMB");
      const contact = await contactsDb(env.DB).ensureInboundContact({
        phone,
        waId: event.message.contactPhone,
      });
      contactsChanged = true;
      const ingested = await conversationsDb(env.DB).ingestHistoryMessage(contact, {
        id: event.message.id,
        phoneNumberId: event.phoneNumberId,
        channelId: channel.id,
        messageType: event.message.type,
        textBody: event.message.textBody,
        content: event.message.content,
        timestamp: Number(event.message.timestamp),
      }, event.message.direction);
      changedConversations.add(ingested.conversationId);
      continue;
    }
    if (event.kind === "contact_sync") {
      if (["applied", "ignored"].includes(
        (await statusInbox.applyState(eventRecord.event_key)) ?? "",
      )) continue;
      const channel = await whatsappChannelsDb(env.DB).getByPhoneNumberId(event.phoneNumberId);
      if (!channel || channel.wabaId !== event.wabaId || channel.status !== "active"
        || channel.connectionMode !== "coexistence") {
        await statusInbox.markIgnored(eventRecord.event_key);
        continue;
      }
      const normalized = normalizePhone(`+${event.item.contact.phone_number.replace(/^\+/, "")}`);
      if (!normalized) throw new Error("Meta enviou contato inválido no app state sync");
      const existingSync = await env.DB.prepare(
        `SELECT source_updated_at FROM whatsapp_channel_contacts wc
         JOIN contacts c ON c.id=wc.contact_id
         WHERE wc.channel_id=?1 AND c.phone=?2`,
      ).bind(channel.id, normalized).first<{ source_updated_at: string }>();
      const sourceUpdatedAt = new Date(Number(event.item.metadata.timestamp) * 1000).toISOString();
      if (existingSync && existingSync.source_updated_at > sourceUpdatedAt) {
        await statusInbox.markIgnored(eventRecord.event_key);
        continue;
      }
      const displayName = event.item.action === "add"
        ? event.item.contact.full_name ?? event.item.contact.first_name
        : undefined;
      const contact = await contactsDb(env.DB).ensureInboundContact({
        phone: normalized,
        waId: event.item.contact.phone_number.replace(/^\+/, ""),
        ...(displayName ? { profileName: displayName } : {}),
      });
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO whatsapp_channel_contacts
           (channel_id,contact_id,state,source_updated_at,display_name)
           VALUES(?1,?2,?3,?4,?5)
           ON CONFLICT(channel_id,contact_id) DO UPDATE SET
             state=excluded.state,
             source_updated_at=excluded.source_updated_at,
             display_name=CASE WHEN excluded.state='active' THEN excluded.display_name ELSE display_name END,
             updated_at=datetime('now')
           WHERE excluded.source_updated_at >= whatsapp_channel_contacts.source_updated_at`,
        ).bind(
          channel.id,
          contact.id,
          event.item.action === "add" ? "active" : "removed",
          sourceUpdatedAt,
          displayName ?? null,
        ),
        env.DB.prepare(
          `INSERT INTO contact_history_events
           (id,contact_id,event_type,actor_type,summary,metadata_json)
           VALUES(?1,?2,'whatsapp_app_contact_sync','meta',?3,?4)`,
        ).bind(
          crypto.randomUUID(),
          contact.id,
          event.item.action === "add"
            ? "Contato sincronizado pelo WhatsApp Business App"
            : "Contato removido da agenda do WhatsApp Business App",
          JSON.stringify({ channelId: channel.id, action: event.item.action }),
        ),
        env.DB.prepare(
          `UPDATE whatsapp_channels SET contact_sync_status='complete',last_error=NULL,
           updated_at=datetime('now') WHERE id=?1`,
        ).bind(channel.id),
      ]);
      contactsChanged = true;
      await statusInbox.markIgnored(eventRecord.event_key);
      continue;
    }
    if (event.kind === "user_preference") {
      const changed = await contactsDb(env.DB).applyUserPreference(
        {
          waId: event.preference.wa_id,
          userId: event.preference.user_id,
        },
        event.preference.value,
      );
      contactsChanged ||= changed > 0;
      continue;
    }
    if (event.kind === "template_status") {
      const accountId = (await getCredentialsForWaba(env, event.wabaId))?.accountId;
      const eventAt = event.timestamp ?? Math.floor(Date.now() / 1000);
      const reason = event.template.reason && event.template.reason !== "NONE"
        ? sanitizeMetaDetail(event.template.reason)
        : null;
      const rawDetail = event.template.rejection_info?.reason ??
        event.template.other_info?.description;
      const rawRecommendation = event.template.rejection_info?.recommendation;
      const detail = rawDetail ? sanitizeMetaDetail(rawDetail) : null;
      const recommendation = rawRecommendation
        ? sanitizeMetaDetail(rawRecommendation)
        : null;
      let changed = await templatesDb(env.DB).setStatusFromWebhook({
        accountId,
        name: event.template.message_template_name,
        language: event.template.message_template_language.replace("-", "_"),
        metaId: String(event.template.message_template_id),
        status: operationalTemplateStatus(event.template.event),
        category: event.template.message_template_category,
        reason,
        detail,
        recommendation,
        eventAt,
      });
      if (!changed && !await hasStoredTemplate(env, {
        accountId,
        metaId: String(event.template.message_template_id),
        name: event.template.message_template_name,
        language: event.template.message_template_language.replace("-", "_"),
      })) {
        await syncTemplatesAuthoritatively(env, event.wabaId);
        changed = 1;
      }
      templatesChanged ||= changed > 0;
      await statusInbox.markIgnored(eventRecord.event_key);
      continue;
    }

    const error = firstStatusError(event);
    // Estados intermediários de qualidade/aceite não são entrega. Persistimos
    // o evento para auditoria, mas não os gravamos nos estados legados da inbox.
    if (
      event.status.status === 'held_for_quality_assessment' ||
      event.status.status === 'paused'
    ) {
      await statusInbox.markIgnored(eventRecord.event_key);
      continue;
    }
    const internalStatus = event.status.status === 'accepted' ? 'sent' : event.status.status;
    const conversationUpdate = await conversationSendsDb(env.DB).applyStatus({
      messageId: event.status.id,
      opaqueId: event.status.biz_opaque_callback_data,
      phoneNumberId: event.phoneNumberId,
      status: internalStatus,
      timestamp: Number(event.status.timestamp),
      errorCode: error?.code,
      errorDetail: error?.detail,
    });
    if (conversationUpdate)
      changedConversations.add(conversationUpdate.conversationId);

    if (!["delivered", "read", "failed"].includes(event.status.status)) {
      await statusInbox.markIgnored(eventRecord.event_key);
      continue;
    }
    if (error?.code === "131050") {
      const campaignTarget = await env.DB.prepare(
        "SELECT contact_id FROM campaign_contacts WHERE message_id = ?1 LIMIT 1",
      )
        .bind(event.status.id)
        .first<{ contact_id: string }>();
      const contactId =
        conversationUpdate?.contactId ?? campaignTarget?.contact_id;
      if (contactId) {
        contactsChanged ||=
          (await contactsDb(env.DB).setStatus([contactId], "opt_out")) > 0;
      }
    }
    const updated = await campaignContactsDb(env.DB).updateByMessageId(
      event.status.id,
      event.status.status,
      error ? { code: error.code, detail: error.detail } : undefined,
    );
    const statusContactId = updated?.contact_id ?? conversationUpdate?.contactId;
    if (statusContactId && event.status.recipient_user_id)
      await contactsDb(env.DB).setUserId(
        statusContactId,
        event.status.recipient_user_id,
      );
    if (event.status.pricing) {
      const destination = event.status.recipient_id
        ? countryFromE164(event.status.recipient_id)
        : null;
      const pricing = pricingDb(env.DB);
      const cards = destination
        ? await pricing.activeRateCards(new Date(Number(event.status.timestamp) * 1000).toISOString())
        : [];
      const currency = destination
        ? cards.find((card) =>
            card.countryIso === destination.countryIso || card.market === destination.market,
          )?.currency ?? null
        : null;
      await pricing.recordMessagePricing({
        messageId: event.status.id,
        campaignId: updated?.campaign_id,
        contactId: updated?.contact_id,
        pricingModel: event.status.pricing.pricing_model,
        pricingType: event.status.pricing.type,
        pricingCategory: event.status.pricing.category,
        countryIso: destination?.countryIso,
        currency,
        eventKey: eventRecord.event_key,
      });
      if (updated?.campaign_id)
        await pricing.reconcileCampaignCost(updated.campaign_id);
    }
    if (!updated) {
      if (setupMessageId && event.status.id === setupMessageId) {
        // A mensagem real do assistente de instalação não pertence a uma
        // campanha. Seus callbacks comprovam o gate do setup e são terminais;
        // mantê-los pendentes criaria retry e backlog infinitos.
        await statusInbox.markIgnored(eventRecord.event_key);
      } else {
        await statusInbox.markPending(
          eventRecord.event_key,
          "campaign_contact_not_found",
        );
      }
      continue;
    }
    await statusInbox.markApplied(eventRecord.event_key, {
      campaignId: updated.campaign_id,
      contactId: updated.contact_id,
    });
    if (!updated.applied) continue;
    changedCampaigns.add(updated.campaign_id);

    if (error?.code === "132015" || error?.code === "132016") {
      const campaign = await env.DB.prepare(
        `SELECT c.template_name,c.template_language,wc.account_id
         FROM campaigns c LEFT JOIN whatsapp_channels wc ON wc.id=c.channel_id
         WHERE c.id=?1`,
      )
        .bind(updated.campaign_id)
        .first<{ template_name: string; template_language: string; account_id: string | null }>();
      if (campaign) {
        templatesChanged ||=
          (await templatesDb(env.DB).setStatusFromWebhook({
            accountId: campaign.account_id ?? undefined,
            name: campaign.template_name,
            language: campaign.template_language,
            status: error.code === "132015" ? "PAUSED" : "DISABLED",
          })) > 0;
      }
    }
  }

  for (const campaignId of changedCampaigns) {
    await broadcastToHub(env, {
      type: "invalidate",
      keys: [["campaigns"], ["campaign", campaignId], ["dashboard"]],
    });
  }
  if (contactsChanged)
    await broadcastToHub(env, {
      type: "invalidate",
      keys: [["contacts"], ["dashboard"]],
    });
  if (templatesChanged)
    await broadcastToHub(env, {
      type: "invalidate",
      keys: [["templates"], ["campaigns"]],
    });
  for (const conversationId of changedConversations) {
    await broadcastToHub(env, {
      type: "invalidate",
      keys: [
        ["conversations"],
        ["conversations", "detail", conversationId],
        ["conversations", "messages", conversationId],
        ["conversations", "ai", conversationId],
        ["conversions", "conversation", conversationId],
      ],
    });
  }
}
