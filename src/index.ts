import { createApp } from "./api/router";
import { handleWebhookBatch } from "./queue/webhook-consumer";
import type { MetaWebhookEvent } from "./api/webhook";
import { reconcileCampaignCounters } from "./cron/reconcile";
import { cleanupExpiredData } from "./cron/cleanup";
import { reconcilePendingStatusEvents } from "./cron/reconcile-status-events";
import { checkUpcomingRateCard, reconcilePricingAnalytics } from "./cron/pricing";
import { reconcileMetaConversions } from "./cron/conversion-reconciliation";
import { broadcastToHub } from "./api/realtime";
import { ensureStatusEventReconciliationSchema } from "./db/status-events";
import { redactOperationalDetail } from "./domain/redaction";
import { settingsDb } from "./db/settings";
import { whatsappChannelsDb } from "./db/whatsapp-channels";
import {
  handleAutomationBatch,
  type AutomationQueueEvent,
} from "./ai/automation";
import {
  handleConversionQueueMessage,
  logConversionQueueFailure,
  sweepConversionOutbox,
  type ConversionQueueEvent,
} from "./queue/conversion-consumer";
import { reconcileAiModelCatalog } from "./ai/model-catalog";

const app = createApp();

type QueueMessageLike<T> = {
  body: T;
  attempts: number;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
};

export async function processWebhookMessages(
  messages: readonly QueueMessageLike<MetaWebhookEvent>[],
  env: Env,
  handler: (
    events: MetaWebhookEvent[],
    env: Env,
  ) => Promise<void> = handleWebhookBatch,
): Promise<void> {
  for (const message of messages) {
    try {
      await handler([message.body], env);
      message.ack();
    } catch (error) {
      const delaySeconds = Math.min(
        300,
        5 * 2 ** Math.max(0, message.attempts - 1),
      );
      console.error(
        JSON.stringify({
          level: "error",
          msg: "Webhook da Queue falhou; retry individual",
          attempts: message.attempts,
          delaySeconds,
          error: redactOperationalDetail(
            error instanceof Error ? error.message : error,
          ),
        }),
      );
      message.retry({ delaySeconds });
    }
  }
}

export async function processAutomationMessages(
  messages: readonly QueueMessageLike<AutomationQueueEvent>[],
  env: Env,
  handler: (
    events: AutomationQueueEvent[],
    env: Env,
  ) => Promise<import("./ai/automation").AutomationEventResult[] | void> = handleAutomationBatch,
): Promise<void> {
  for (const message of messages) {
    try {
      const results = await handler([message.body], env);
      const result = results?.[0];
      if (result?.disposition === "retry") {
        const delaySeconds = Math.min(
          300,
          5 * 2 ** Math.max(0, message.attempts - 1),
        );
        message.retry({ delaySeconds });
      } else message.ack();
    } catch (error) {
      const delaySeconds = Math.min(
        300,
        5 * 2 ** Math.max(0, message.attempts - 1),
      );
      console.error(
        JSON.stringify({
          level: "error",
          msg: "Automação da Queue falhou; retry individual",
          attempts: message.attempts,
          delaySeconds,
          error: redactOperationalDetail(
            error instanceof Error ? error.message : error,
          ),
        }),
      );
      message.retry({ delaySeconds });
    }
  }
}

export function isAutomationQueue(
  env: Pick<Env, "AUTOMATION_QUEUE_NAME">,
  queueName: string,
): boolean {
  const configuredName = env.AUTOMATION_QUEUE_NAME?.trim();
  if (configuredName) return queueName === configuredName;
  return queueName === "inbox-automation" || queueName.endsWith("-inbox-automation");
}

export function isConversionQueue(
  env: Pick<Env, "CAPI_QUEUE_NAME">,
  queueName: string,
): boolean {
  const configuredName = env.CAPI_QUEUE_NAME?.trim();
  if (configuredName) return queueName === configuredName;
  return queueName === "meta-conversions" || queueName.endsWith("-meta-conversions");
}

export async function processConversionMessages(
  messages: readonly QueueMessageLike<ConversionQueueEvent>[],
  env: Env,
  handler: typeof handleConversionQueueMessage = handleConversionQueueMessage,
): Promise<void> {
  for (const message of messages) {
    try {
      const result = await handler(message.body, env, message.attempts);
      if (result.action === "retry")
        message.retry({ delaySeconds: result.delaySeconds });
      else message.ack();
    } catch (error) {
      logConversionQueueFailure(error, message.attempts);
      const delaySeconds = Math.min(
        3600,
        10 * 2 ** Math.max(0, message.attempts - 1),
      );
      message.retry({ delaySeconds });
    }
  }
}

export default {
  fetch: app.fetch,
  async queue(batch, env) {
    if (isConversionQueue(env, batch.queue)) {
      await processConversionMessages(
        batch.messages as unknown as QueueMessageLike<ConversionQueueEvent>[],
        env,
      );
      return;
    }
    if (isAutomationQueue(env, batch.queue)) {
      await processAutomationMessages(
        batch.messages as unknown as QueueMessageLike<AutomationQueueEvent>[],
        env,
      );
      return;
    }
    await processWebhookMessages(batch.messages, env);
  },
  async scheduled(_event, env) {
    const startedAt = new Date().toISOString();
    const failures: string[] = [];
    const settings = settingsDb(env.DB);
    await settings.set("cron_last_result", JSON.stringify({ status: "running", startedAt, finishedAt: null, failures: [] }));
    await settings.set("cron_last_run", startedAt);
    try {
    try {
      const catalog = await reconcileAiModelCatalog(env);
      console.log(JSON.stringify({
        level: "info",
        msg: "catálogo OpenAI curado reconciliado pelo manifesto da release",
        ...catalog,
      }));
    } catch (error) {
      console.error(JSON.stringify({
        level: "warn",
        msg: "catálogo de modelos de IA não reconciliado",
        error: redactOperationalDetail(error instanceof Error ? error.message : error),
      }));
      failures.push("Atualização dos modelos de IA");
    }
    await ensureStatusEventReconciliationSchema(env.DB);
    const statusReconciliation = await reconcilePendingStatusEvents(env.DB);
    if (statusReconciliation.errors) failures.push("Atualização dos status de mensagens");
    const fixed = await reconcileCampaignCounters(env.DB);
    try {
      const conversions = await sweepConversionOutbox(env);
      if (conversions.queued)
        console.log(JSON.stringify({
          level: "info",
          msg: "outbox de conversões reenfileirada",
          ...conversions,
        }));
    } catch (error) {
      console.error(JSON.stringify({
        level: "warn",
        msg: "outbox de conversões não reenfileirada",
        error: redactOperationalDetail(
          error instanceof Error ? error.message : error,
        ),
      }));
      failures.push("Recuperação de conversões pendentes");
    }
    try {
      const representatives = new Map<string, string>();
      for (const channel of await whatsappChannelsDb(env.DB).list())
        if (channel.status === "active" && !representatives.has(channel.accountId))
          representatives.set(channel.accountId, channel.id);
      for (const [accountId, channelId] of representatives) {
        try {
          const reconciliation = await reconcileMetaConversions(env, { trigger: "cron", channelId });
          if (reconciliation.status !== "skipped" && reconciliation.status !== "succeeded")
            failures.push(`Conciliação de conversões ${accountId}`);
          if (reconciliation.status !== "skipped")
            console.log(JSON.stringify({
              level: reconciliation.status === "succeeded" ? "info" : "warn",
              msg: reconciliation.status === "succeeded"
                ? "conversões Meta reconciliadas"
                : "conversões Meta não reconciliadas",
              accountId,
              status: reconciliation.status,
              rows: reconciliation.rows,
              pages: reconciliation.pages,
              retryable: reconciliation.retryable,
              detail: reconciliation.detail,
            }));
        } catch (error) {
          failures.push(`Conciliação de conversões ${accountId}`);
          console.error(JSON.stringify({
            level: "warn",
            msg: "conversões Meta não reconciliadas",
            accountId,
            error: redactOperationalDetail(error instanceof Error ? error.message : error),
          }));
        }
      }
    } catch (error) {
      console.error(JSON.stringify({
        level: "warn",
        msg: "reconciliador de conversões Meta falhou",
        error: redactOperationalDetail(error instanceof Error ? error.message : error),
      }));
      failures.push("Conciliação de conversões");
    }
    const cleaned = await cleanupExpiredData(
      env.DB,
      await whatsappChannelsDb(env.DB).hasAny(),
      env.MEDIA,
    );
    try {
      const pricing = await reconcilePricingAnalytics(env);
      if (!pricing.skipped)
        console.log(JSON.stringify({ level: "info", msg: "pricing analytics sincronizado", ...pricing }));
    } catch (error) {
      console.error(JSON.stringify({
        level: "warn",
        msg: "pricing analytics não sincronizado",
        error: redactOperationalDetail(error instanceof Error ? error.message : error),
      }));
      failures.push("Atualização das informações de custos");
    }
    const rateCard = await checkUpcomingRateCard(env);
    if (rateCard.required && !rateCard.covered)
      console.warn(JSON.stringify({
        level: "warn",
        msg: "rate card do próximo trimestre ainda não foi importado",
        effectiveFrom: rateCard.effectiveFrom,
      }));
    if (fixed) console.log(`[cron] contadores reconciliados: ${fixed}`);
    for (const campaignId of statusReconciliation.campaignIds) {
      await broadcastToHub(env, {
        type: "invalidate",
        keys: [["campaigns"], ["campaign", campaignId], ["dashboard"]],
      });
    }
    if (statusReconciliation.scanned) {
      console.log(
        JSON.stringify({
          level: statusReconciliation.errors ? "warn" : "info",
          msg: "status órfãos reconciliados",
          ...statusReconciliation,
        }),
      );
    }
    if (
      cleaned.sessions ||
      cleaned.statusEvents ||
      cleaned.conversationMessages ||
      cleaned.conversationMedia ||
      cleaned.aiDrafts ||
      cleaned.staleAiDrafts ||
      cleaned.reconciledConversations ||
      cleaned.emptyConversations ||
      cleaned.expiredWorkflowWaits ||
      cleaned.legacySecrets
    )
      console.log(
        JSON.stringify({
          level: "info",
          msg: "retenção concluída",
          ...cleaned,
        }),
      );
    } catch (error) {
      failures.push("A manutenção foi interrompida antes de concluir todas as etapas");
      throw error;
    } finally {
      await settings.set("cron_last_result", JSON.stringify({
        status: failures.length ? "failed" : "succeeded",
        startedAt,
        finishedAt: new Date().toISOString(),
        failures,
      }));
    }
  },
} satisfies ExportedHandler<Env, MetaWebhookEvent>;

// Placeholders exigidos pelo wrangler.jsonc — implementados nas Tasks 8-11
export { RealtimeHub } from "./do/RealtimeHub";
export { PhoneThrottle } from "./do/PhoneThrottle";
export { CampaignSendWorkflow } from "./workflows/CampaignSendWorkflow";
export { SetupHealthWorkflow } from "./workflows/SetupHealthWorkflow";
