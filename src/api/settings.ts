import { Hono } from "hono";
import { z } from "zod";
import { settingsDb } from "../db/settings";
import { contactsDb } from "../db/contacts";
import {
  getCredentials,
  getCredentialsForChannelId,
  getMetaSecrets,
} from "../whatsapp/credentials";
import { whatsappChannelsDb } from "../db/whatsapp-channels";
import { whatsappClient } from "../whatsapp/client";
import { templatesDb } from "../db/templates";
import { probeMeta } from "../whatsapp/health";
import { pilotConfiguration, pilotRunConfiguration } from "../domain/pilot";
import {
  homologationCapabilityExecution,
  probeAvailableAiModel,
  probeGroundedAiModel,
  selectedAiExecution,
} from "../ai/selected-binding";
import {
  codexHubConfigured,
  disconnectCodexHub,
  listCodexHubModels,
  readCodexHubLogin,
  readCodexHubStatus,
  startCodexHubLogin,
} from "../ai/adapters/codex-hub";
import { readJsonBody } from "./body";
import {
  SMARTZAP_COEXISTENCE_WEBHOOK_FIELDS,
  SMARTZAP_REQUIRED_META_WEBHOOK_FIELDS,
} from "../whatsapp/flows";
import {
  AiModelSelectionUnavailableError,
  aiModelsDb,
  supportsGlobalAiSelection,
} from "../db/ai-models";
import {
  aiCapabilityHomologationReportSchema,
  aiHomologationReportSchema,
  smartZapAiRequestSchema,
} from "../ai/contract";
import { hasValidQaMutationCredential } from "../middleware/auth";
import {
  externalProviderForModel,
  providerCredentialStatuses,
} from "../ai/provider-credentials";
import {
  extractKnowledgeSources,
  knowledgeIndexConfig,
  knowledgeSearchHealth,
  extractPdfText,
  normalizeKnowledgeText,
  searchKnowledge,
} from "../knowledge/service";

// Schema por campo: throttle_mps é numérico com teto (string livre viraria NaN
// e desativaria o throttle no workflow). IDs vazios permitem desconectar uma
// configuração salva; qualquer valor não vazio continua exigindo o formato Meta.
const MetaIdSchema = z.string().trim().refine(
  (value) => value === "" || /^\d{5,32}$/.test(value),
  "ID Meta inválido",
);
const PutSchema = z
  .object({
    whatsapp_phone_id: MetaIdSchema.optional(),
    whatsapp_waba_id: MetaIdSchema.optional(),
    throttle_mode: z.enum(["automatic", "maximum", "manual"]).optional(),
    throttle_mps: z.coerce.number().int().positive().max(1000).optional(),
  })
  .strict();
const InboxSettingsSchema = z
  .object({
    retention_days: z.number().int().min(7).max(365).optional(),
    human_mode_timeout_hours: z.number().int().min(0).max(168).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "configuração vazia");
const TestContactSchema = z.object({
  name: z.string().trim().max(120).optional().default(""),
  phone: z.string().trim().max(32),
}).strict().refine((value) => {
  const digits = value.phone.replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 15;
}, "telefone inválido");
const AiCenterSchema = z.object({
  strategyMarketing: z.string().max(12_000),
  strategyUtility: z.string().max(12_000),
  utilityJudgeTemplate: z.string().max(12_000),
  flowFormTemplate: z.string().max(12_000),
  generateFlowForm: z.boolean(),
}).strict();
const AiModelSelectionSchema = z.object({
  primaryModelKey: z.string().trim().min(1).max(200),
  fallbackModelKey: z.string().trim().min(1).max(200).nullable(),
  reasoningEffort: z.enum(["low", "medium", "high"]).default("low"),
  executionBackend: z.enum(["codex_hub", "openai_byok"]).default("openai_byok"),
}).strict();
const CodexLoginStatusSchema = z.object({
  loginId: z.string().trim().min(1).max(200),
}).strict();

type CodexHubModelList = {
  models: Array<{
    id: string;
    name: string;
    default: boolean;
    defaultReasoningEffort: string | null;
    supportedReasoningEfforts: string[];
  }>;
};

function codexModelId(modelId: string): string {
  return modelId.replace(/^openai\//, "");
}

async function availableCodexModelIds(env: Env): Promise<Set<string> | null> {
  if (!codexHubConfigured(env)) return null;
  try {
    const result = await listCodexHubModels<CodexHubModelList>(env);
    return new Set(result.models.map((model) => model.id));
  } catch {
    return null;
  }
}
const AiModelProbeSchema = z.object({
  modelKey: z.string().trim().min(1).max(200),
}).strict();

const reasoningOperationalScenario = {
  low: {
    prompt: "Encontre o menor inteiro positivo n tal que n deixa resto 3 na divisão por 7, resto 5 na divisão por 11 e resto 8 na divisão por 13. Responda somente com o número.",
    expected: "346",
  },
  medium: {
    // Explicita os sete pontos por eixo. "Grade 6 por 6" também pode ser
    // interpretada como seis células por eixo, o que muda o total de caminhos
    // e tornava este teste não determinístico entre modelos.
    prompt: "No reticulado de pontos com coordenadas inteiras de (0,0) até (6,6), conte os caminhos mínimos de (0,0) até (6,6), movendo a cada passo somente uma unidade para a direita ou uma unidade para baixo, que não passam pelo ponto (3,3). Responda somente com o número.",
    expected: "524",
  },
  high: {
    // Mantém exatamente o cenário REASON-05 já aprovado no contrato. A versão
    // anterior desta pergunta tinha equações inconsistentes e não possuía
    // solução inteira, embora esperasse 385.
    prompt: "Encontre o número de três algarismos ABC. Os algarismos são distintos, A+B+C=16, o número é divisível por 7 e inverter os algarismos aumenta o número em 198. Responda somente com o número.",
    expected: "385",
  },
} as const;
const AI_CENTER_DEFAULTS = {
  strategyMarketing: "Crie mensagens de marketing claras e persuasivas, usando somente os fatos fornecidos. Não invente ofertas, preços ou prazos.",
  strategyUtility: "Crie avisos transacionais objetivos, sem linguagem promocional, urgência artificial ou incentivo de compra.",
  utilityJudgeTemplate: "Classifique o conteúdo como UTILITY ou MARKETING e explique objetivamente qualquer trecho promocional.",
  flowFormTemplate: "Gere um formulário MiniApp em JSON estrito, curto, acessível e com no máximo cinco telas.",
  generateFlowForm: true,
};

type UsageGraphResponse = {
  data?: {
    viewer?: {
      accounts?: Array<{
        workersInvocationsAdaptive?: Array<{ sum?: { requests?: number | null } }>;
        d1AnalyticsAdaptiveGroups?: Array<{
          sum?: {
            rowsRead?: number | null;
            rowsWritten?: number | null;
          };
        }>;
        d1StorageAdaptiveGroups?: Array<{
          max?: { databaseSizeBytes?: number | null };
        }>;
      }>;
    };
  };
  errors?: Array<{ message?: string }>;
};

const monthStart = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
};

const sum = (values: Array<number | null | undefined>) =>
  values.reduce<number>((total, value) => total + (Number(value) || 0), 0);

/** Métricas que o Worker obtém de bindings, sem depender de token externo. */
async function bindingUsage(env: Env) {
  const [webhookQueue, automationQueue, conversionQueue, conversionDlq] = await Promise.all([
    env.WEBHOOK_QUEUE.metrics(),
    env.AUTOMATION_QUEUE.metrics(),
    env.CAPI_QUEUE.metrics(),
    env.CAPI_DLQ.metrics(),
  ]);
  return {
    queues: {
      backlog: webhookQueue.backlogCount + automationQueue.backlogCount +
        conversionQueue.backlogCount + conversionDlq.backlogCount,
      backlogBytes: webhookQueue.backlogBytes + automationQueue.backlogBytes +
        conversionQueue.backlogBytes + conversionDlq.backlogBytes,
      items: [
        { name: "meta-webhooks", backlog: webhookQueue.backlogCount },
        { name: "inbox-automation", backlog: automationQueue.backlogCount },
        { name: "meta-conversions", backlog: conversionQueue.backlogCount },
        { name: "meta-conversions-dlq", backlog: conversionDlq.backlogCount },
      ],
    },
  };
}

/**
 * A Analytics API cobre invocações mensais do Worker e linhas lidas/escritas
 * do D1. O token fica exclusivamente como secret do Worker e nunca é enviado
 * ao navegador. Falha de permissão não derruba as métricas de binding.
 */
async function cloudflareAnalyticsUsage(env: Env) {
  if (!env.CLOUDFLARE_ANALYTICS_TOKEN || !env.CLOUDFLARE_ACCOUNT_ID) {
    return { available: false as const, reason: "not_configured" as const };
  }
  const start = monthStart().toISOString();
  const end = new Date().toISOString();
  const query = `query SmartZapInfrastructureUsage(
    $accountTag: string!, $datetimeStart: string!, $datetimeEnd: string!,
    $dateStart: Date!, $dateEnd: Date!, $scriptName: string!, $databaseId: string
  ) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        workersInvocationsAdaptive(limit: 10000, filter: {
          scriptName: $scriptName, datetime_geq: $datetimeStart, datetime_leq: $datetimeEnd
        }) { sum { requests } }
        d1AnalyticsAdaptiveGroups(limit: 10000, filter: {
          date_geq: $dateStart, date_leq: $dateEnd, databaseId: $databaseId
        }) { sum { rowsRead rowsWritten } }
        d1StorageAdaptiveGroups(limit: 10000, filter: {
          date_geq: $dateStart, date_leq: $dateEnd, databaseId: $databaseId
        }) { max { databaseSizeBytes } }
      }
    }
  }`;
  try {
    const response = await fetch("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.CLOUDFLARE_ANALYTICS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query,
        variables: {
          accountTag: env.CLOUDFLARE_ACCOUNT_ID,
          datetimeStart: start,
          datetimeEnd: end,
          dateStart: start.slice(0, 10),
          dateEnd: end.slice(0, 10),
          scriptName: env.CLOUDFLARE_WORKER_NAME || "smartzap-cf",
          databaseId: env.CLOUDFLARE_D1_DATABASE_ID,
        },
      }),
    });
    const payload = (await response.json()) as UsageGraphResponse;
    const account = payload.data?.viewer?.accounts?.[0];
    if (!response.ok || payload.errors?.length || !account) {
      return { available: false as const, reason: "unavailable" as const };
    }
    return {
      available: true as const,
      workersRequests: sum(
        (account.workersInvocationsAdaptive ?? []).map((group) => group.sum?.requests),
      ),
      databaseRowsRead: sum(
        (account.d1AnalyticsAdaptiveGroups ?? []).map((group) => group.sum?.rowsRead),
      ),
      databaseRowsWritten: sum(
        (account.d1AnalyticsAdaptiveGroups ?? []).map((group) => group.sum?.rowsWritten),
      ),
      // A métrica de storage é um ponto no tempo por dia; o maior valor no
      // período evita somar o mesmo banco repetidamente.
      databaseStorageBytes: Math.max(
        0,
        ...(account.d1StorageAdaptiveGroups ?? []).map(
          (group) => Number(group.max?.databaseSizeBytes) || 0,
        ),
      ),
    };
  } catch {
    return { available: false as const, reason: "unavailable" as const };
  }
}

async function inboxSettings(db: D1Database) {
  const settings = settingsDb(db);
  const [retentionRaw, timeoutRaw] = await Promise.all([
    settings.get("inbox_retention_days"),
    settings.get("inbox_human_mode_timeout_hours"),
  ]);
  const retention = Number(retentionRaw ?? 365);
  const timeout = Number(timeoutRaw ?? 0);
  return {
    retention_days:
      Number.isInteger(retention) && retention >= 7 && retention <= 365
        ? retention
        : 365,
    human_mode_timeout_hours:
      Number.isInteger(timeout) && timeout >= 0 && timeout <= 168 ? timeout : 0,
  };
}

export const settingsRoutes = new Hono<{ Bindings: Env }>()
  .get("/codex-hub", async (c) => {
    if (!codexHubConfigured(c.env)) return c.json({ configured: false as const, status: "not_installed" as const });
    try {
      return c.json({ configured: true as const, ...(await readCodexHubStatus(c.env)) });
    } catch {
      return c.json({ configured: true as const, status: "degraded" as const }, 503);
    }
  })
  .post("/codex-hub/login", async (c) => {
    if (!codexHubConfigured(c.env)) return c.json({ error: "EA Codex Hub não está instalado neste app" }, 409);
    return c.json(await startCodexHubLogin(c.env));
  })
  .post("/codex-hub/login/status", async (c) => {
    const raw = await readJsonBody(c, 2_048);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = CodexLoginStatusSchema.safeParse(raw.value);
    if (!body.success) return c.json({ error: "autorização Codex inválida" }, 400);
    return c.json(await readCodexHubLogin(c.env, body.data.loginId));
  })
  .post("/codex-hub/models", async (c) => {
    if (!codexHubConfigured(c.env)) return c.json({ error: "EA Codex Hub não está instalado neste app" }, 409);
    return c.json(await listCodexHubModels(c.env));
  })
  .delete("/codex-hub", async (c) => {
    if (!codexHubConfigured(c.env)) return c.json({ error: "EA Codex Hub não está instalado neste app" }, 409);
    return c.json(await disconnectCodexHub(c.env));
  })
  .get("/ai-models", async (c) => {
    const models = aiModelsDb(c.env.DB);
    const [available, selection, providerStatuses, codexModelIds] = await Promise.all([
      models.list(),
      models.selectionState(),
      providerCredentialStatuses(c.env),
      availableCodexModelIds(c.env),
    ]);
    const configuredProviders = new Set(
      providerStatuses.filter((status) => status.configured).map((status) => status.provider),
    );
    const hubAvailable = codexHubConfigured(c.env);
    const executionBackend = selection.executionBackend;
    const transportConfigured = hubAvailable || configuredProviders.has("openai");
    const homologated = available.filter((model) => model.provider === "openai"
      && supportsGlobalAiSelection(model)
      && transportConfigured);
    return c.json({
      models: homologated,
      codexModelKeys: codexModelIds
        ? homologated.filter((model) => codexModelIds.has(codexModelId(model.modelId))).map((model) => model.key)
        : [],
      codexCatalogStatus: !hubAvailable ? "not_installed" as const
        : codexModelIds ? "available" as const
          : "unavailable" as const,
      selection: {
        primaryModelKey: selection.primaryModelKey,
        fallbackModelKey: selection.fallbackModelKey,
        reasoningEffort: selection.reasoningEffort,
        executionBackend,
      },
      alerts: selection.alerts,
      gateway: {
        id: c.env.AI_GATEWAY_ID || "smartzap",
        transport: executionBackend,
        externalProvidersConfigured: configuredProviders.has("openai"),
        codexHubConfigured: hubAvailable,
        billingMode: executionBackend === "codex_hub" ? "chatgpt_subscription" as const : "byok" as const,
        requiresProviderKeys: executionBackend !== "codex_hub",
      },
    });
  })
  .put("/ai-models/selection", async (c) => {
    const raw = await readJsonBody(c, 4_096);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = AiModelSelectionSchema.safeParse(raw.value);
    if (!body.success) return c.json({ error: "seleção de modelos inválida" }, 400);
    {
      const [catalog, statuses, codexModelIds] = await Promise.all([
        aiModelsDb(c.env.DB).list(),
        providerCredentialStatuses(c.env),
        body.data.executionBackend === "codex_hub"
          ? availableCodexModelIds(c.env)
          : Promise.resolve(null),
      ]);
      const configured = new Set(statuses.filter((status) => status.configured).map((status) => status.provider));
      const requested = [body.data.primaryModelKey, body.data.fallbackModelKey]
        .filter((key): key is string => Boolean(key));
      const incompatible = requested.some((key) => {
        const model = catalog.find((candidate) => candidate.key === key);
        const provider = model ? externalProviderForModel(model) : null;
        return provider !== "openai" || (body.data.executionBackend === "openai_byok" && !configured.has("openai"));
      });
      if (incompatible)
        return c.json({ error: "adicione e valide sua chave OpenAI antes de selecionar o modelo" }, 409);
      if (body.data.executionBackend === "codex_hub" && !codexHubConfigured(c.env))
        return c.json({ error: "o EA Codex Hub não está instalado neste app" }, 409);
      if (body.data.executionBackend === "codex_hub" && !codexModelIds)
        return c.json({ error: "conecte sua assinatura ChatGPT antes de escolher um modelo do Codex" }, 409);
      if (body.data.executionBackend === "codex_hub") {
        const unavailableInCodex = requested.some((key) => {
          const model = catalog.find((candidate) => candidate.key === key);
          return !model || !codexModelIds!.has(codexModelId(model.modelId));
        });
        if (unavailableInCodex)
          return c.json({ error: "escolha um modelo homologado que esteja disponível na sua assinatura ChatGPT" }, 409);
      }
    }
    const updated = await aiModelsDb(c.env.DB).setSelection(
      body.data.primaryModelKey,
      body.data.fallbackModelKey,
      body.data.reasoningEffort,
      body.data.executionBackend,
    );
    if (!updated)
      return c.json({ error: "selecione somente modelos homologados e distintos" }, 409);
    return c.json(body.data);
  })
  .get("/ai-models/homologation", async (c) => {
    if (!(await hasValidQaMutationCredential(c))) return c.notFound();
    const store = aiModelsDb(c.env.DB);
    const [models, capabilities] = await Promise.all([
      store.list(true),
      store.listCapabilityHomologations(),
    ]);
    return c.json({
      contractVersion: models[0]?.contractVersion ?? "smartzap-ai-contract/v1",
      models,
      capabilities,
    });
  })
  .post("/ai-models/homologation", async (c) => {
    if (!(await hasValidQaMutationCredential(c))) return c.notFound();
    const raw = await readJsonBody(c, 16_384);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = z.object({ report: aiHomologationReportSchema }).strict()
      .safeParse(raw.value);
    if (!body.success)
      return c.json({ error: "relatório de homologação inválido" }, 400);
    try {
      const id = crypto.randomUUID();
      const models = aiModelsDb(c.env.DB);
      await models.recordHomologation(id, body.data.report);
      return c.json({ id, model: await models.get(body.data.report.modelKey) }, 201);
    } catch (error) {
      return c.json({
        error: error instanceof Error ? error.message : "homologação rejeitada",
      }, 409);
    }
  })
  .post("/ai-models/capability-run", async (c) => {
    if (!(await hasValidQaMutationCredential(c))) return c.notFound();
    const raw = await readJsonBody(c, 128_000);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = z.object({ request: smartZapAiRequestSchema }).strict()
      .safeParse(raw.value);
    if (!body.success)
      return c.json({ error: "requisição de capacidade inválida" }, 400);
    try {
      const result = await homologationCapabilityExecution(
        c.env,
        body.data.request.modelKey,
        body.data.request,
      );
      return c.json({ result });
    } catch (error) {
      return c.json({
        error: error instanceof Error ? error.message : "execução rejeitada",
      }, 409);
    }
  })
  .post("/ai-models/capability-homologation", async (c) => {
    if (!(await hasValidQaMutationCredential(c))) return c.notFound();
    const raw = await readJsonBody(c, 32_768);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = z.object({ report: aiCapabilityHomologationReportSchema }).strict()
      .safeParse(raw.value);
    if (!body.success)
      return c.json({ error: "relatório de capacidade inválido" }, 400);
    try {
      const id = crypto.randomUUID();
      const store = aiModelsDb(c.env.DB);
      await store.recordCapabilityHomologation(id, body.data.report);
      return c.json({
        id,
        model: await store.get(body.data.report.modelKey),
        capabilities: await store.listCapabilityHomologations(
          body.data.report.modelKey,
        ),
      }, 201);
    } catch (error) {
      return c.json({
        error: error instanceof Error ? error.message : "homologação rejeitada",
      }, 409);
    }
  })
  .post("/ai-models/test", async (c) => {
    const raw = await readJsonBody(c, 4_096);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = AiModelProbeSchema.safeParse(raw.value);
    if (!body.success) return c.json({ error: "modelo inválido" }, 400);
    try {
      const result = await probeAvailableAiModel(c.env, body.data.modelKey);
      if (result.status === "error")
        return c.json({
          ok: false,
          modelKey: body.data.modelKey,
          provider: result.provider,
          error: result.error.code === "timeout"
            ? "o modelo excedeu o tempo limite do teste"
            : result.error.code === "rate_limit"
              ? "o provedor limitou temporariamente o teste"
              : result.error.code === "quota"
                ? "o provedor recusou o teste por falta de saldo ou cota"
                : result.error.code === "authentication"
                  ? "o provedor recusou as credenciais configuradas"
                  : "o provedor não devolveu uma resposta válida para o teste",
          errorCode: result.error.code,
          retryable: result.error.retryable,
        }, 502);
      return c.json({
        ok: true,
        modelKey: body.data.modelKey,
        provider: result.provider,
        modelId: result.modelId,
        durationMs: result.durationMs,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "modelo indisponível";
      return c.json({ error: message }, message.includes("homologados") ? 409 : 503);
    }
  })
  .post("/ai-models/reasoning-test", async (c) => {
    try {
      const store = aiModelsDb(c.env.DB);
      const selection = await store.selectionState();
      const model = await store.get(selection.primaryModelKey);
      if (!model || !supportsGlobalAiSelection(model))
        return c.json({ error: "salve primeiro um modelo homologado" }, 409);
      if (!model.capabilities.includes("REASONING"))
        return c.json({ error: "o modelo selecionado não foi homologado para raciocínio" }, 409);

      const effort = selection.reasoningEffort;
      const scenario = reasoningOperationalScenario[effort];
      const requestId = crypto.randomUUID();
      const result = await homologationCapabilityExecution(
        c.env,
        model.key,
        {
          contractVersion: "smartzap-ai-contract/v1",
          requestId,
          idempotencyKey: `reasoning-ui:${requestId}`,
          profile: "reasoning",
          modelKey: model.key,
          messages: [{ role: "user", content: scenario.prompt }],
          responseFormat: { type: "text" },
          // O limite inclui os tokens internos de raciocínio. Esforços médio e
          // alto podem consumir mais de 256 tokens antes da resposta final;
          // use o mesmo teto já homologado pela matriz de capacidades.
          maxOutputTokens: 512,
          deadlineMs: 60_000,
          reasoning: { effort, exposeSummary: false },
        },
      );
      if (result.status !== "success")
        return c.json({
          error: "o provedor não concluiu o teste de raciocínio",
          errorCode: result.error.code,
        }, 502);
      if (result.provider !== model.provider || result.modelId !== model.modelId)
        return c.json({ error: "o provedor respondeu com um modelo diferente do selecionado" }, 502);
      if (!result.reasoning?.providerConfirmed)
        return c.json({ error: "a OpenAI não confirmou raciocínio nativo nesta execução" }, 502);
      if (result.reasoning.contentExposed)
        return c.json({ error: "o teste foi interrompido porque conteúdo interno de raciocínio foi exposto" }, 502);
      const answer = result.output.type === "text" ? result.output.text.trim() : "";
      if (!new RegExp(`(^|\\D)${scenario.expected}(\\D|$)`).test(answer))
        return c.json({ error: "o modelo concluiu o teste, mas devolveu uma resposta incorreta" }, 502);

      return c.json({
        ok: true,
        provider: result.provider,
        modelKey: model.key,
        modelId: result.modelId,
        effort,
        providerConfirmed: true,
        contentExposed: false,
        durationMs: result.durationMs,
        usage: result.usage,
      });
    } catch (error) {
      return c.json({
        error: error instanceof Error ? error.message : "não foi possível executar o teste de raciocínio",
      }, 503);
    }
  })
  .post("/ai-diagnostics", async (c) => {
    try {
      const store = aiModelsDb(c.env.DB);
      const indexConfig = knowledgeIndexConfig(c.env);
      const [selection, credentials, knowledge] = await Promise.all([
        store.selectionState(),
        providerCredentialStatuses(c.env),
        knowledgeSearchHealth(c.env.AI_SEARCH, indexConfig),
      ]);
      const openAi = credentials.find((item) => item.provider === "openai");
      if (selection.executionBackend === "openai_byok" && !openAi?.configured)
        return c.json({
          ok: false,
          stage: "openai_key",
          error: "adicione e valide sua chave OpenAI",
        }, 409);
      if (selection.executionBackend === "codex_hub" && !codexHubConfigured(c.env))
        return c.json({
          ok: false,
          stage: "codex_hub",
          error: "o EA Codex Hub não está instalado neste app",
        }, 409);
      if (!selection.primary || selection.primary.provider !== "openai")
        return c.json({
          ok: false,
          stage: "model_selection",
          error: "selecione um modelo OpenAI homologado",
        }, 409);
      if (!knowledge.ready)
        return c.json({
          ok: false,
          stage: "knowledge_search",
          error: "a base de conhecimento ainda não está pronta",
          knowledge,
        }, 503);
      const knownDocument = await c.env.DB.prepare(
        `SELECT id,name,r2_key,mime_type FROM knowledge_documents
         WHERE status='ready' AND deleted_at IS NULL
           AND (?3=1 OR (ai_search_instance_id=?1 AND ai_search_embedding_model=?2))
         ORDER BY updated_at DESC,id LIMIT 1`,
      ).bind(indexConfig.instanceId, indexConfig.embeddingModel, indexConfig.rollbackMode ? 1 : 0)
        .first<{ id: string; name: string; r2_key: string; mime_type: string }>();
      if (!knownDocument)
        return c.json({
          ok: false,
          stage: "knowledge_source",
          error: "adicione e indexe ao menos um documento antes do teste completo",
          knowledge,
        }, 409);
      const storedSource = await c.env.MEDIA.get(knownDocument.r2_key);
      if (!storedSource)
        return c.json({ ok: false, stage: "knowledge_source", error: "arquivo-fonte não está mais disponível", knowledge }, 409);
      // O índice contém o texto da fonte; o nome do arquivo não é uma consulta
      // de conteúdo confiável, especialmente para nomes técnicos de auditoria.
      const sourceText = knownDocument.mime_type === "application/pdf"
        ? await extractPdfText(await storedSource.arrayBuffer())
        : normalizeKnowledgeText(knownDocument.mime_type, await storedSource.text());
      const retrieval = await searchKnowledge(c.env.AI_SEARCH, sourceText.slice(0, 500), {
        documentIds: [knownDocument.id],
        maxResults: 1,
        scoreThreshold: 0,
        indexConfig,
      });
      const sources = extractKnowledgeSources(retrieval);
      if (sources.length === 0)
        return c.json({
          ok: false,
          stage: "knowledge_retrieval",
          error: "o AI Search não recuperou a fonte conhecida",
          knowledge,
        }, 502);
      const result = await probeGroundedAiModel(c.env, selection.primary.key, sources);
      if (result.status === "error")
        return c.json({
          ok: false,
          stage: "generation",
          error: result.error.code,
          retryable: result.error.retryable,
          gateway: c.env.AI_GATEWAY_ID || "smartzap",
          model: selection.primary.modelId,
          knowledge,
        }, 502);
      return c.json({
        ok: true,
        gateway: selection.executionBackend === "codex_hub"
          ? "ea-codex-hub"
          : c.env.AI_GATEWAY_ID || "smartzap",
        transport: selection.executionBackend,
        model: selection.primary.modelId,
        durationMs: result.durationMs,
        credentialFingerprint: selection.executionBackend === "openai_byok"
          ? openAi?.fingerprint ?? null
          : null,
        source: { found: true, documentName: knownDocument.name },
        knowledge,
      });
    } catch (error) {
      return c.json({
        ok: false,
        stage: "configuration",
        error: error instanceof AiModelSelectionUnavailableError
          ? error.issue
          : "não foi possível concluir o diagnóstico",
      }, 503);
    }
  })
  .get("/ai-center", async (c) => {
    const settings = settingsDb(c.env.DB);
    const stored = await settings.get("ai_center_config");
    if (!stored) return c.json(AI_CENTER_DEFAULTS);
    try {
      return c.json(AiCenterSchema.parse({ ...AI_CENTER_DEFAULTS, ...JSON.parse(stored) }));
    } catch {
      return c.json(AI_CENTER_DEFAULTS);
    }
  })
  .put("/ai-center", async (c) => {
    const raw = await readJsonBody(c, 64_000);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const parsed = AiCenterSchema.safeParse(raw.value);
    if (!parsed.success) return c.json({ error: "configuração de IA inválida" }, 400);
    await settingsDb(c.env.DB).set("ai_center_config", JSON.stringify(parsed.data));
    return c.json(parsed.data);
  })
  .get("/test-contact", async (c) => {
    const settings = settingsDb(c.env.DB);
    const phone = await settings.get("test_contact_phone");
    if (!phone) return c.json({ contact: null });
    return c.json({ contact: { name: await settings.get("test_contact_name") || "", phone } });
  })
  .put("/test-contact", async (c) => {
    const raw = await readJsonBody(c, 8_192);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const parsed = TestContactSchema.safeParse(raw.value);
    if (!parsed.success) return c.json({ error: "contato de teste inválido" }, 400);
    const phone = `+${parsed.data.phone.replace(/\D/g, "")}`;
    const settings = settingsDb(c.env.DB);
    await Promise.all([
      settings.set("test_contact_name", parsed.data.name),
      settings.set("test_contact_phone", phone),
    ]);
    // Configurar o número é a declaração explícita de que ele será usado
    // apenas para teste. Mantemos o contato elegível para a prévia e a fila
    // seguirem exatamente o mesmo caminho do envio real.
    await contactsDb(c.env.DB).ensureTestRecipient({
      phone,
      name: parsed.data.name || undefined,
    });
    return c.json({ contact: { name: parsed.data.name, phone } });
  })
  .post("/test-contact/ensure", async (c) => {
    const settings = settingsDb(c.env.DB);
    const phone = await settings.get("test_contact_phone");
    if (!phone) return c.json({ error: "nenhum contato de teste configurado" }, 409);
    const name = (await settings.get("test_contact_name")) || undefined;
    const contact = await contactsDb(c.env.DB).ensureTestRecipient({ phone, name });
    return c.json({ contact });
  })
  .delete("/test-contact", async (c) => {
    const settings = settingsDb(c.env.DB);
    await Promise.all([
      settings.delete("test_contact_name"),
      settings.delete("test_contact_phone"),
    ]);
    return c.json({ ok: true });
  })
  .get("/infrastructure-usage", async (c) => {
    const [bindings, analytics, whatsappThisMonth, whatsappLast24h] = await Promise.all([
      bindingUsage(c.env),
      cloudflareAnalyticsUsage(c.env),
      c.env.DB.prepare(
        `SELECT COUNT(*) AS total
         FROM campaign_contacts
         WHERE status IN ('sent', 'delivered', 'read')
           AND updated_at >= datetime('now', 'start of month')`,
      ).first<{ total: number }>(),
      c.env.DB.prepare(
        `SELECT COUNT(*) AS total
         FROM campaign_contacts
         WHERE status IN ('sent', 'delivered', 'read')
           AND updated_at >= datetime('now', '-24 hours')`,
      ).first<{ total: number }>(),
    ]);
    return c.json({
      periodStart: monthStart().toISOString(),
      fetchedAt: new Date().toISOString(),
      workers: analytics.available
        ? { available: true, requests: analytics.workersRequests }
        : { available: false, requests: null },
      queues: bindings.queues,
      database: {
        storageBytes: analytics.available ? analytics.databaseStorageBytes : null,
        analyticsAvailable: analytics.available,
        rowsRead: analytics.available ? analytics.databaseRowsRead : null,
        rowsWritten: analytics.available ? analytics.databaseRowsWritten : null,
      },
      whatsapp: {
        sentThisMonth: Number(whatsappThisMonth?.total) || 0,
        sentLast24h: Number(whatsappLast24h?.total) || 0,
      },
      analytics: {
        configured: Boolean(c.env.CLOUDFLARE_ANALYTICS_TOKEN),
        available: analytics.available,
        reason: analytics.available ? null : analytics.reason,
      },
    });
  })
  .get("/inbox", async (c) => c.json(await inboxSettings(c.env.DB)))
  .patch("/inbox", async (c) => {
    const raw = await readJsonBody(c, 8_192);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = InboxSettingsSchema.safeParse(raw.value);
    if (!body.success)
      return c.json({ error: "configurações do Inbox inválidas" }, 400);
    const settings = settingsDb(c.env.DB);
    await Promise.all(
      Object.entries(body.data).map(([key, value]) =>
        settings.set(
          key === "retention_days"
            ? "inbox_retention_days"
            : "inbox_human_mode_timeout_hours",
          String(value),
        ),
      ),
    );
    return c.json(await inboxSettings(c.env.DB));
  })
  .get("/", async (c) => {
    const s = settingsDb(c.env.DB);
    const meta = await getMetaSecrets(c.env).catch(() => null);
    return c.json({
      // Token NUNCA sai da API — nem prefixo; só o fato de existir
      whatsapp_token: { configured: Boolean(meta?.token) },
      meta_app_id: meta?.appId || null,
      meta_app_secret: { configured: Boolean(meta?.appSecret) },
      whatsapp_phone_id: await s.get("whatsapp_phone_id"),
      whatsapp_waba_id: await s.get("whatsapp_waba_id"),
      throttle_mps: await s.get("throttle_mps"),
      throttle_mode: await s.get("throttle_mode") ?? "automatic",
    });
  })
  .get("/health", async (c) => {
    const indexConfig = knowledgeIndexConfig(c.env);
    let databaseOk = false;
    try {
      databaseOk =
        (await c.env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>())
          ?.ok === 1;
    } catch {
      /* reporta false abaixo */
    }
    const requestedChannelId = c.req.query("channelId")?.trim() || null;
    const selectedChannel = requestedChannelId
      ? await whatsappChannelsDb(c.env.DB).getById(requestedChannelId)
      : null;
    if (requestedChannelId && !selectedChannel)
      return c.json({ error: "canal não encontrado" }, 404);
    const credentials = await (selectedChannel
      ? getCredentialsForChannelId(c.env, selectedChannel.id)
      : getCredentials(c.env)).catch(() => null);
    const metaConfigured = Boolean(credentials?.token && credentials.phoneId);
    const approvedTemplates = credentials?.wabaId
      ? ((
          await c.env.DB.prepare(
            `SELECT COUNT(*) AS n FROM templates
             WHERE status='APPROVED' AND (?1 IS NULL OR account_id=?1)`,
          ).bind(credentials.accountId).first<{ n: number }>()
        )?.n ?? 0)
      : 0;
    const templatesConfigured = Boolean(
      credentials?.wabaId && approvedTemplates > 0,
    );
    const metaProbe = credentials?.wabaId ? await probeMeta(credentials) : null;
    const metaLive = metaProbe?.ok ?? false;
    const metaSecrets = await getMetaSecrets(c.env).catch(() => null);
    const webhookSecretsConfigured = Boolean(
      metaSecrets?.appSecret && metaSecrets.verifyToken,
    );
    const hasCoexistenceChannel = selectedChannel
      ? selectedChannel.connectionMode === "coexistence"
      : Boolean((await c.env.DB.prepare(
          "SELECT 1 AS found FROM whatsapp_channels WHERE connection_mode='coexistence' AND status<>'offboarded' LIMIT 1",
        ).first<{ found: number }>())?.found);
    const requiredWebhookFields = [
      ...SMARTZAP_REQUIRED_META_WEBHOOK_FIELDS,
      ...(hasCoexistenceChannel ? SMARTZAP_COEXISTENCE_WEBHOOK_FIELDS : []),
    ];
    const appWebhookMissingFields = metaProbe?.health
      ? requiredWebhookFields.filter(
          (field) => !metaProbe.health!.appWebhookFields.includes(field),
        )
      : null;
    const webhookConfigured =
      webhookSecretsConfigured &&
      Boolean(metaProbe?.health?.webhookSubscribed) &&
      appWebhookMissingFields?.length === 0;
    const turnstileEnabled = c.env.TURNSTILE_ENABLED === "true";
    const turnstileConfigured =
      !turnstileEnabled ||
      Boolean(c.env.TURNSTILE_SECRET && c.env.TURNSTILE_SITE_KEY);
    const pilot = pilotConfiguration(c.env);
    const aiEnabled = c.env.AI_ENABLED === "true";
    const ai = await selectedAiExecution(c.env)
      .then(({ config }) => ({
        enabled: config.enabled,
        configured: config.configured,
        ready: config.ready,
        model: config.model as string | null,
        status: !config.enabled
          ? "disabled" as const
          : config.ready
            ? "ready" as const
            : "not_configured" as const,
        reason: null,
      }))
      .catch((error: unknown) => {
        if (!(error instanceof AiModelSelectionUnavailableError)) throw error;
        return {
          enabled: aiEnabled,
          configured: false,
          ready: false,
          model: null,
          status: aiEnabled ? "selection_required" as const : "disabled" as const,
          reason: error.issue,
        };
      });
    const [knowledgeCounts, agentCounts, aiGlobalSetting, knowledgeSearch] = await Promise.all([
      c.env.DB.prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status='ready'
                          AND (?3=1 OR (ai_search_instance_id=?1
                          AND ai_search_embedding_model=?2))
                         THEN 1 ELSE 0 END) AS ready,
                SUM(CASE WHEN status='indexing' THEN 1 ELSE 0 END) AS indexing,
                SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
                MAX(updated_at) AS last_updated_at
         FROM knowledge_documents WHERE status<>'deleted'`,
      ).bind(indexConfig.instanceId, indexConfig.embeddingModel, indexConfig.rollbackMode ? 1 : 0).first<{
        total: number;
        ready: number | null;
        indexing: number | null;
        failed: number | null;
        last_updated_at: string | null;
      }>(),
      c.env.DB.prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN active=1 THEN 1 ELSE 0 END) AS active
         FROM ai_agents`,
      ).first<{ total: number; active: number | null }>(),
      settingsDb(c.env.DB).get("ai_global_enabled"),
      knowledgeSearchHealth(c.env.AI_SEARCH, indexConfig),
    ]);
    const pilotRun = await pilotRunConfiguration(c.env.DB).catch(() => ({
      active: false,
      label: null,
      maxAttempts: null,
      attempts: 0,
    }));
    const pilotConfigured =
      !pilot.enforced ||
      (pilot.enabled &&
        pilot.recipientConfigured &&
        pilot.templateAllowlistConfigured &&
        pilot.maxAttempts !== null &&
        pilot.maxRunsPerDay !== null &&
        pilot.timeWindowEnabled &&
        pilotRun.active);
    return c.json({
      databaseOk,
      metaConfigured,
      metaLive,
      meta: metaProbe
        ? {
            verificationStatus: metaProbe.verificationStatus,
            retryable: metaProbe.retryable,
            qualityRating: metaProbe.health?.qualityRating ?? null,
            phoneBelongsToWaba: metaProbe.health?.phoneBelongsToWaba ?? null,
            phoneWebhookCallbackUrl:
              metaProbe.health?.phoneWebhookCallbackUrl ?? null,
            effectiveWebhookCallbackUrl:
              metaProbe.health?.effectiveWebhookCallbackUrl ?? null,
            effectiveWebhookCallbackMatches:
              metaProbe.health?.effectiveWebhookCallbackMatches ?? null,
            codeVerificationStatus:
              metaProbe.health?.codeVerificationStatus ?? null,
            messagingLimit: metaProbe.health?.messagingLimit ?? null,
            throughputLevel: metaProbe.health?.throughputLevel ?? null,
            throughputMps: metaProbe.health?.throughputMps ?? null,
            webhookSubscribed: metaProbe.health?.webhookSubscribed ?? null,
            phoneStatus: metaProbe.health?.phoneStatus ?? null,
            platformType: metaProbe.health?.platformType ?? null,
            accountMode: metaProbe.health?.accountMode ?? null,
            subscribedAppIds: metaProbe.health?.subscribedAppIds ?? null,
            webhookCallbackUrl: metaProbe.health?.webhookCallbackUrl ?? null,
            webhookCallbackMatches:
              metaProbe.health?.webhookCallbackMatches ?? null,
            tokenAppId: metaProbe.health?.tokenAppId ?? null,
            tokenAppMatches: metaProbe.health?.tokenAppMatches ?? null,
            tokenValid:
              metaProbe.health?.tokenValid ??
              (metaProbe.verificationStatus === "credential_invalid"
                ? false
                : null),
            tokenType: metaProbe.health?.tokenType ?? null,
            tokenScopes: metaProbe.health?.tokenScopes ?? null,
            tokenRequiredScopesPresent:
              metaProbe.health?.tokenRequiredScopesPresent ?? null,
            tokenWabaTargeted: metaProbe.health?.tokenWabaTargeted ?? null,
            tokenExpiresAt: metaProbe.health?.tokenExpiresAt ?? null,
            tokenDataAccessExpiresAt:
              metaProbe.health?.tokenDataAccessExpiresAt ?? null,
            appWebhookActive: metaProbe.health?.appWebhookActive ?? null,
            appWebhookFields: metaProbe.health?.appWebhookFields ?? null,
            appWebhookMessagesSubscribed:
              metaProbe.health?.appWebhookMessagesSubscribed ?? null,
            appWebhookRequiredFieldsPresent:
              appWebhookMissingFields
                ? appWebhookMissingFields.length === 0
                : null,
            appWebhookMissingFields,
            appWebhookCallbackUrl:
              metaProbe.health?.appWebhookCallbackUrl ?? null,
            error: metaProbe.error,
            code: metaProbe.code,
            httpStatus: metaProbe.httpStatus,
            fbtraceId: metaProbe.fbtraceId,
          }
        : null,
      templatesConfigured,
      approvedTemplates,
      webhookConfigured,
      webhookSecretsConfigured,
      turnstileConfigured,
      turnstileEnabled,
      pilot: { ...pilot, run: pilotRun },
      ai: {
        enabled: ai.enabled,
        configured: ai.configured,
        ready: ai.ready,
        model: ai.model,
        status: ai.status,
        reason: ai.reason,
      },
      knowledge: {
        searchConfigured: knowledgeSearch.configured,
        searchReady: knowledgeSearch.ready,
        instanceId: knowledgeSearch.instanceId,
        embeddingModel: knowledgeSearch.embeddingModel,
        actualEmbeddingModel: knowledgeSearch.actualEmbeddingModel,
        status: knowledgeSearch.status,
        total: Number(knowledgeCounts?.total ?? 0),
        ready: Number(knowledgeCounts?.ready ?? 0),
        indexing: Number(knowledgeCounts?.indexing ?? 0),
        failed: Number(knowledgeCounts?.failed ?? 0),
        lastUpdatedAt: knowledgeCounts?.last_updated_at ?? null,
      },
      agents: {
        globalEnabled: aiGlobalSetting === "true",
        total: Number(agentCounts?.total ?? 0),
        active: Number(agentCounts?.active ?? 0),
      },
      readyForPilot:
        databaseOk &&
        metaConfigured &&
        metaLive &&
        templatesConfigured &&
        webhookConfigured &&
        turnstileConfigured &&
        pilotConfigured,
    });
  })
  .put("/", async (c) => {
    const raw = await readJsonBody(c, 16_384);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = PutSchema.safeParse(raw.value);
    if (!body.success) return c.json({ error: "payload inválido" }, 400);
    const s = settingsDb(c.env.DB);
    const connectionChanged =
      body.data.whatsapp_phone_id !== undefined ||
      body.data.whatsapp_waba_id !== undefined;
    if (connectionChanged) {
      const channel = await c.env.DB.prepare(
        "SELECT id FROM whatsapp_channels WHERE status<>'offboarded' LIMIT 1",
      ).first<{ id: string }>();
      if (channel) return c.json({
        error: "Esta instalação já usa Canais WhatsApp; altere número e WABA pela gestão de canais.",
        code: "WHATSAPP_CHANNELS_REQUIRED",
      }, 409);
    }
    for (const [k, v] of Object.entries(body.data)) {
      if (v === undefined) continue;
      await s.set(k, String(v));
    }
    if (!connectionChanged) return c.json({ ok: true });

    // A lista local é a fonte usada por Inbox e campanhas. Ao conectar ou
    // trocar o número/WABA, ela precisa refletir a Meta imediatamente, sem
    // obrigar o operador a descobrir uma segunda ação em Templates.
    const credentials = await getCredentials(c.env);
    if (!credentials?.wabaId)
      return c.json({ ok: true, templateSync: { status: "pending" } });
    const db = templatesDb(c.env.DB);
    const lockId = crypto.randomUUID();
    if (!(await db.tryAcquireSyncLock(lockId)))
      return c.json({ ok: true, templateSync: { status: "in_progress" } });
    try {
      const templates = await whatsappClient(credentials).fetchTemplates(
        credentials.wabaId,
      );
      // replaceFromMeta roda somente depois da resposta completa da Meta;
      // uma falha de rede jamais apaga a cópia local já utilizável.
      await db.replaceFromMeta(templates, credentials.accountId);
      return c.json({
        ok: true,
        templateSync: { status: "synced", synced: templates.length },
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "falha ao sincronizar templates";
      // A sincronização é um efeito posterior à persistência. Falha da Meta não
      // pode transformar um salvamento já concluído em erro nem fazer a UI
      // descartar Phone ID/WABA válidos.
      return c.json({
        ok: true,
        templateSync: { status: "failed", detail },
      });
    } finally {
      await db.releaseSyncLock(lockId);
    }
  });
