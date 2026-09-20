import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Cpu, Database, ExternalLink, KeyRound, Sparkles, Trash2, Zap } from "lucide-react";
import { Card, PageError } from "../components/ui";
import { api } from "../lib/api";

type OpenAiCredential = {
  provider: "openai";
  configured: boolean;
  fingerprint: string | null;
  validatedAt: string | null;
};

type CredentialsResponse = { mode: "byok"; providers: OpenAiCredential[] };

type AiModel = {
  key: string;
  provider: "openai";
  modelId: string;
  displayName: string;
  capabilities: string[];
  lastHomologatedAt: string | null;
  costTier: "low" | "medium" | "high" | "unknown";
};

type ModelsResponse = {
  models: AiModel[];
  codexModelKeys: string[];
  codexCatalogStatus: "not_installed" | "available" | "unavailable";
  selection: {
    primaryModelKey: string;
    fallbackModelKey: string | null;
    reasoningEffort: "low" | "medium" | "high";
    executionBackend: "codex_hub" | "openai_byok";
  };
  alerts: Array<{ role: "primary" | "fallback"; modelKey: string; message: string }>;
  gateway: {
    id: string;
    billingMode: "chatgpt_subscription" | "byok";
    requiresProviderKeys: boolean;
    codexHubConfigured: boolean;
  };
};

type CodexStatusResponse = {
  configured: boolean;
  status?: "not_installed" | "degraded";
  connection?: {
    status: "disconnected" | "authorizing" | "connected" | "reauth_required";
    maskedEmail: string | null;
    plan: string | null;
  };
};

type CodexLogin = { loginId: string; verificationUrl: string; userCode: string };

type KnowledgeHealth = {
  searchConfigured: boolean;
  searchReady: boolean;
  instanceId: string;
  embeddingModel: string;
  actualEmbeddingModel: string | null;
  status: string | null;
  total: number;
  ready: number;
  indexing: number;
  failed: number;
  lastUpdatedAt: string | null;
};

type HealthResponse = { knowledge: KnowledgeHealth };

type DiagnosticsResponse = {
  ok: true;
  gateway: string;
  transport: "codex_hub" | "openai_byok";
  model: string;
  durationMs: number;
  credentialFingerprint: string | null;
  source: { found: true; documentName: string };
  knowledge: {
    configured: boolean;
    ready: boolean;
    instanceId: string;
    embeddingModel: string;
    actualEmbeddingModel: string | null;
    status: string | null;
  };
};

type ReasoningTestResponse = {
  ok: true;
  provider: "openai";
  modelKey: string;
  modelId: string;
  effort: "low" | "medium" | "high";
  providerConfirmed: true;
  contentExposed: false;
  durationMs: number;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    reasoningTokens?: number | null;
  };
};

const costLabel: Record<AiModel["costTier"], string> = {
  low: "custo relativo baixo",
  medium: "custo relativo médio",
  high: "custo relativo alto",
  unknown: "custo ainda não classificado",
};

function friendlyDate(value: string | null) {
  if (!value) return "ainda não validada";
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

export default function AICenter() {
  const queryClient = useQueryClient();
  const [apiKey, setApiKey] = useState("");
  const [selection, setSelection] = useState<ModelsResponse["selection"] | null>(null);
  const [codexLogin, setCodexLogin] = useState<CodexLogin | null>(null);
  const [confirmGlobalDisconnect, setConfirmGlobalDisconnect] = useState(false);

  const credentials = useQuery({
    queryKey: ["ai-provider-credentials"],
    queryFn: () => api<CredentialsResponse>("/api/settings/ai-providers"),
  });
  const models = useQuery({
    queryKey: ["ai-models"],
    queryFn: () => api<ModelsResponse>("/api/settings/ai-models"),
  });
  const health = useQuery({
    queryKey: ["settings-health"],
    queryFn: () => api<HealthResponse>("/api/settings/health"),
  });
  const codex = useQuery({
    queryKey: ["codex-hub"],
    queryFn: () => api<CodexStatusResponse>("/api/settings/codex-hub"),
    refetchInterval: (query) => query.state.data?.connection?.status === "authorizing" ? 2_500 : false,
  });

  useEffect(() => {
    if (models.data && !selection) setSelection(models.data.selection);
  }, [models.data, selection]);

  const openAi = credentials.data?.providers.find((item) => item.provider === "openai");
  const selected = selection ?? models.data?.selection;
  const visibleModels = useMemo(() => {
    const catalog = models.data?.models ?? [];
    if (selected?.executionBackend !== "codex_hub") return catalog;
    const allowed = new Set(models.data?.codexModelKeys ?? []);
    return catalog.filter((model) => allowed.has(model.key));
  }, [models.data?.models, models.data?.codexModelKeys, selected?.executionBackend]);
  const primary = useMemo(
    () => visibleModels.find((model) => model.key === selected?.primaryModelKey),
    [visibleModels, selected?.primaryModelKey],
  );
  const fallback = useMemo(
    () => visibleModels.find((model) => model.key === selected?.fallbackModelKey),
    [visibleModels, selected?.fallbackModelKey],
  );

  const refreshAi = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["ai-provider-credentials"] }),
      queryClient.invalidateQueries({ queryKey: ["ai-models"] }),
      queryClient.invalidateQueries({ queryKey: ["settings-health"] }),
      queryClient.invalidateQueries({ queryKey: ["codex-hub"] }),
    ]);
  };

  const saveCredential = useMutation({
    mutationFn: () => api("/api/settings/ai-providers/openai/credentials", {
      method: "POST",
      body: JSON.stringify({ apiKey: apiKey.trim() }),
    }),
    onSuccess: async () => {
      setApiKey("");
      setSelection(null);
      await refreshAi();
    },
    onError: () => setApiKey(""),
  });
  const removeCredential = useMutation({
    mutationFn: () => api("/api/settings/ai-providers/openai/credentials", { method: "DELETE" }),
    onSuccess: async () => {
      setSelection(null);
      await refreshAi();
    },
  });
  const saveSelection = useMutation({
    mutationFn: () => api<ModelsResponse["selection"]>("/api/settings/ai-models/selection", {
      method: "PUT",
      body: JSON.stringify(selected),
    }),
    onSuccess: async (saved) => {
      setSelection(saved);
      await refreshAi();
    },
  });
  const startCodexLogin = useMutation({
    mutationFn: () => api<CodexLogin>("/api/settings/codex-hub/login", { method: "POST" }),
    onSuccess: (login) => {
      setCodexLogin(login);
      window.open(login.verificationUrl, "_blank", "noopener,noreferrer");
    },
  });
  const verifyCodexLogin = useMutation({
    mutationFn: () => api("/api/settings/codex-hub/login/status", {
      method: "POST",
      body: JSON.stringify({ loginId: codexLogin?.loginId }),
    }),
    onSuccess: async () => {
      await refreshAi();
      const refreshed = await queryClient.fetchQuery({
        queryKey: ["codex-hub"],
        queryFn: () => api<CodexStatusResponse>("/api/settings/codex-hub"),
      });
      if (refreshed.connection?.status === "connected") setCodexLogin(null);
    },
  });
  const disconnectCodex = useMutation({
    mutationFn: () => api<{ disconnected: true }>("/api/settings/codex-hub", { method: "DELETE" }),
    onSuccess: async () => {
      setConfirmGlobalDisconnect(false);
      setCodexLogin(null);
      await refreshAi();
    },
  });
  const diagnostics = useMutation({
    mutationFn: () => api<DiagnosticsResponse>("/api/settings/ai-diagnostics", { method: "POST" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["settings-health"] });
    },
  });
  const reasoningTest = useMutation({
    mutationFn: () => api<ReasoningTestResponse>("/api/settings/ai-models/reasoning-test", {
      method: "POST",
    }),
  });

  const initialError = credentials.error || models.error || health.error || codex.error;
  const actionError = startCodexLogin.error || verifyCodexLogin.error || disconnectCodex.error || saveCredential.error || removeCredential.error || saveSelection.error || diagnostics.error || reasoningTest.error;
  const knowledge = health.data?.knowledge;
  const codexConnected = codex.data?.connection?.status === "connected";
  const backendReady = selected?.executionBackend === "codex_hub"
    ? codexConnected
    : Boolean(openAi?.configured);
  const canSaveSelection = Boolean(primary && backendReady && (!selected?.fallbackModelKey || fallback));
  const reasoningAvailable = Boolean(primary?.capabilities.includes("REASONING"));
  const reasoningTestAvailable = reasoningAvailable && selected?.executionBackend === "openai_byok";
  const selectionIsSaved = Boolean(
    selected
    && models.data
    && selected.primaryModelKey === models.data.selection.primaryModelKey
    && selected.fallbackModelKey === models.data.selection.fallbackModelKey
    && selected.reasoningEffort === models.data.selection.reasoningEffort
    && selected.executionBackend === models.data.selection.executionBackend,
  );
  const effortLabel = { low: "Leve", medium: "Médio", high: "Alto" } as const;

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-20">
      <header className="space-y-3">
        <div className="inline-flex items-center gap-2 text-xs uppercase tracking-[0.2em] text-emerald-300">
          <Sparkles size={16} /> Central de IA
        </div>
        <h1 className="text-heading-1">Configure sua IA</h1>
        <p className="max-w-2xl text-body-sm">
          Use sua assinatura ChatGPT pelo Codex ou mantenha a API OpenAI como alternativa. Depois escolha um modelo aprovado e valide a operação.
        </p>
      </header>

      {initialError && <PageError message={initialError.message} onRetry={() => void refreshAi()} />}
      {actionError && <PageError message={actionError.message} />}

      <Card className="space-y-5 p-6">
        <div className="flex items-start gap-3">
          <span className="rounded-xl bg-emerald-500/10 p-2 text-emerald-300"><Sparkles size={20} /></span>
          <div>
            <h2 className="font-semibold">1. Codex da assinatura</h2>
            <p className="text-sm text-[var(--ds-text-secondary)]">
              Usa a assinatura ChatGPT conectada ao EA Codex Hub desta conta Cloudflare. Não exige chave de API.
            </p>
          </div>
        </div>
        {!codex.data?.configured ? (
          <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">
            O EA Codex Hub ainda não foi instalado para este SmartZap. Reinstale pela edição com Codex para habilitar esta opção.
          </p>
        ) : codexConnected ? (
          <div className="space-y-4 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 text-sm">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 shrink-0 text-emerald-300" size={18} />
              <div>
                <strong>ChatGPT conectado nesta conta Cloudflare</strong>
                <p className="mt-1 text-xs text-[var(--ds-text-secondary)]">
                  {codex.data.connection?.maskedEmail ?? "Conta protegida"}{codex.data.connection?.plan ? ` · plano ${codex.data.connection.plan}` : ""}. O mesmo login pode ser reutilizado por Resenha e outros apps desta conta.
                </p>
              </div>
            </div>
            {confirmGlobalDisconnect ? (
              <div className="space-y-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
                <div>
                  <strong className="text-amber-100">Desconectar de todos os aplicativos?</strong>
                  <p className="mt-1 text-xs text-amber-100/80">
                    Esta conexão pertence ao EA Codex Hub da conta Cloudflare. Resenha, SmartZap e qualquer outro aplicativo desta mesma conta deixarão de usar a assinatura até uma nova autorização.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => setConfirmGlobalDisconnect(false)} disabled={disconnectCodex.isPending} className="h-10 rounded-xl border border-[var(--ds-border-default)] px-4 text-sm font-semibold disabled:opacity-50">
                    Manter conexão
                  </button>
                  <button type="button" onClick={() => disconnectCodex.mutate()} disabled={disconnectCodex.isPending} className="inline-flex h-10 items-center gap-2 rounded-xl border border-red-500/40 px-4 text-sm font-semibold text-red-300 disabled:opacity-50">
                    <Trash2 size={15} /> {disconnectCodex.isPending ? "Desconectando…" : "Desconectar de todos"}
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => setConfirmGlobalDisconnect(true)} className="text-left text-xs font-semibold text-red-300 underline-offset-4 hover:underline">
                Desconectar o Codex desta conta Cloudflare
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-4 rounded-xl border border-[var(--ds-border-subtle)] p-4">
            <div>
              <strong className="text-sm">ChatGPT ainda não conectado</strong>
              <p className="mt-1 text-xs text-[var(--ds-text-muted)]">A autorização abre a página oficial da OpenAI e volta para este mesmo Hub.</p>
            </div>
            {codexLogin ? (
              <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4">
                <p className="text-xs uppercase tracking-[0.16em] text-emerald-300">Código de autorização</p>
                <code className="block text-2xl font-semibold tracking-[0.18em]">{codexLogin.userCode}</code>
                <div className="flex flex-wrap gap-2">
                  <a href={codexLogin.verificationUrl} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-xl border border-emerald-500/40 px-4 text-sm font-semibold text-emerald-200">
                    Abrir OpenAI <ExternalLink size={15} />
                  </a>
                  <button type="button" onClick={() => verifyCodexLogin.mutate()} disabled={verifyCodexLogin.isPending} className="h-10 rounded-xl bg-emerald-700 px-4 text-sm font-semibold text-white disabled:opacity-50">
                    {verifyCodexLogin.isPending ? "Verificando…" : "Já autorizei, verificar agora"}
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => startCodexLogin.mutate()} disabled={startCodexLogin.isPending} className="h-10 rounded-xl bg-emerald-700 px-4 text-sm font-semibold text-white disabled:opacity-50">
                {startCodexLogin.isPending ? "Preparando autorização…" : "Conectar minha assinatura ChatGPT"}
              </button>
            )}
          </div>
        )}
      </Card>

      <Card className="space-y-5 p-6">
        <div className="flex items-start gap-3">
          <span className="rounded-xl bg-emerald-500/10 p-2 text-emerald-300"><KeyRound size={20} /></span>
          <div>
            <h2 className="font-semibold">2. API OpenAI — alternativa opcional</h2>
            <p className="text-sm text-[var(--ds-text-secondary)]">
              Sua chave é cifrada no cofre do SmartZap e nunca volta a aparecer nesta tela.
            </p>
            <p className="mt-1 text-xs text-[var(--ds-text-muted)]">
              Se o Hub estiver indisponível, esta chave pode manter as respostas funcionando. A cobrança da API é separada da assinatura ChatGPT.
            </p>
          </div>
        </div>
        <div className="rounded-xl border border-[var(--ds-border-subtle)] p-4">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <strong className="text-sm">{openAi?.configured ? "OpenAI conectada" : "OpenAI não conectada"}</strong>
              <p className="text-xs text-[var(--ds-text-muted)]">
                {openAi?.configured
                  ? `Identificação ${openAi.fingerprint ?? "protegida"} · validada em ${friendlyDate(openAi.validatedAt)}`
                  : "Cole uma chave da OpenAI para salvar e validar."}
              </p>
            </div>
            {openAi?.configured && <CheckCircle2 className="text-emerald-300" size={20} aria-label="Conectada" />}
          </div>
          <label className="block space-y-2 text-sm">
            <span>{openAi?.configured ? "Substituir chave" : "Chave da OpenAI"}</span>
            <input
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder="sk-…"
              className="h-11 w-full rounded-xl border border-[var(--ds-border-default)] bg-[var(--ds-bg-surface)] px-3"
            />
          </label>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => saveCredential.mutate()}
              disabled={!apiKey.trim() || saveCredential.isPending}
              className="h-10 rounded-xl bg-emerald-700 px-4 text-sm font-semibold text-white disabled:opacity-50"
            >
              {saveCredential.isPending ? "Validando…" : "Salvar e testar"}
            </button>
            {openAi?.configured && (
              <button
                type="button"
                onClick={() => removeCredential.mutate()}
                disabled={removeCredential.isPending}
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-red-500/30 px-4 text-sm text-red-300 disabled:opacity-50"
              >
                <Trash2 size={15} /> Remover chave
              </button>
            )}
          </div>
        </div>
      </Card>

      <Card className="space-y-5 p-6">
        <div className="flex items-start gap-3">
          <span className="rounded-xl bg-emerald-500/10 p-2 text-emerald-300"><Cpu size={20} /></span>
          <div>
            <h2 className="font-semibold">3. Escolher execução e modelo</h2>
            <p className="text-sm text-[var(--ds-text-secondary)]">
              Só aparecem modelos OpenAI que passaram pelo contrato desta versão do SmartZap.
            </p>
          </div>
        </div>
        {credentials.isPending || models.isPending || codex.isPending ? (
          <p className="rounded-xl border border-[var(--ds-border-subtle)] p-4 text-sm text-[var(--ds-text-secondary)]" role="status">
            Verificando modelos homologados…
          </p>
        ) : !openAi?.configured && !codexConnected ? (
          <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">
            Conecte o Codex da assinatura ou adicione uma chave da API OpenAI. Os modelos homologados serão liberados em seguida.
          </p>
        ) : !models.data || models.data.models.length === 0 ? (
          <PageError message="Esta versão ainda não possui um modelo OpenAI homologado disponível." />
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setSelection({
                  ...(selected ?? models.data!.selection),
                  primaryModelKey: models.data!.codexModelKeys.includes(selected?.primaryModelKey ?? "")
                    ? selected!.primaryModelKey
                    : models.data!.codexModelKeys[0] ?? "",
                  fallbackModelKey: null,
                  executionBackend: "codex_hub",
                })}
                disabled={!codexConnected || models.data.codexCatalogStatus !== "available" || models.data.codexModelKeys.length === 0}
                className={`rounded-xl border p-4 text-left disabled:opacity-50 ${selected?.executionBackend === "codex_hub" ? "border-emerald-500 bg-emerald-500/5" : "border-[var(--ds-border-subtle)]"}`}
              >
                <strong className="text-sm">Codex da assinatura</strong>
                <p className="mt-1 text-xs text-[var(--ds-text-muted)]">Recomendado · usa o Hub compartilhado e não consome API OpenAI.</p>
              </button>
              <button
                type="button"
                onClick={() => setSelection({
                  ...(selected ?? models.data!.selection),
                  executionBackend: "openai_byok",
                })}
                disabled={!openAi?.configured}
                className={`rounded-xl border p-4 text-left disabled:opacity-50 ${selected?.executionBackend === "openai_byok" ? "border-emerald-500 bg-emerald-500/5" : "border-[var(--ds-border-subtle)]"}`}
              >
                <strong className="text-sm">API OpenAI</strong>
                <p className="mt-1 text-xs text-[var(--ds-text-muted)]">Usa sua chave própria e cobrança separada da assinatura.</p>
              </button>
            </div>
            {selected?.executionBackend === "codex_hub" && models.data.codexCatalogStatus === "unavailable" && (
              <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">
                O Hub está instalado, mas não conseguiu consultar os modelos da assinatura. Reconecte o ChatGPT e tente novamente.
              </p>
            )}
            {Boolean(models.data?.alerts.length) && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100" role="alert">
                <strong>Escolha um substituto para continuar.</strong>
                {models.data!.alerts.map((alert) => <p className="mt-1 text-xs" key={`${alert.role}:${alert.modelKey}`}>{alert.message}</p>)}
              </div>
            )}
            <div className="grid gap-4 md:grid-cols-2">
              <label className="space-y-2 text-sm">
                <span className="font-medium">Modelo principal</span>
                <select
                  aria-label="Modelo principal de IA"
                  value={primary?.key ?? ""}
                  onChange={(event) => {
                    reasoningTest.reset();
                    setSelection({
                      primaryModelKey: event.target.value,
                      fallbackModelKey: selected?.fallbackModelKey === event.target.value ? null : selected?.fallbackModelKey ?? null,
                      reasoningEffort: selected?.reasoningEffort ?? "low",
                      executionBackend: selected?.executionBackend ?? "codex_hub",
                    });
                  }}
                  className="h-11 w-full rounded-xl border border-[var(--ds-border-default)] bg-[var(--ds-bg-surface)] px-3"
                >
                  <option value="" disabled>Escolha um modelo</option>
                  {visibleModels.map((model) => <option key={model.key} value={model.key}>{model.displayName}</option>)}
                </select>
              </label>
              <label className="space-y-2 text-sm">
                <span className="font-medium">Fallback opcional</span>
                <select
                  aria-label="Modelo fallback de IA"
                  value={fallback?.key ?? ""}
                  onChange={(event) => {
                    reasoningTest.reset();
                    setSelection({
                      primaryModelKey: primary?.key ?? "",
                      fallbackModelKey: event.target.value || null,
                      reasoningEffort: selected?.reasoningEffort ?? "low",
                      executionBackend: selected?.executionBackend ?? "codex_hub",
                    });
                  }}
                  className="h-11 w-full rounded-xl border border-[var(--ds-border-default)] bg-[var(--ds-bg-surface)] px-3"
                >
                  <option value="">Sem fallback</option>
                  {visibleModels.filter((model) => model.key !== primary?.key).map((model) => (
                    <option key={model.key} value={model.key}>{model.displayName}</option>
                  ))}
                </select>
              </label>
            </div>
            {primary && (
              <div className="rounded-xl border border-[var(--ds-border-subtle)] p-4 text-sm">
                <strong>{primary.displayName}</strong>
                <p className="mt-1 text-xs text-[var(--ds-text-secondary)]">
                  ID exato: {primary.modelId} · {costLabel[primary.costTier]} · homologado em {friendlyDate(primary.lastHomologatedAt)}
                </p>
              </div>
            )}
            <label className="block space-y-2 text-sm">
              <span className="font-medium">Esforço de raciocínio</span>
              <select
                aria-label="Esforço de raciocínio"
                value={selected?.reasoningEffort ?? "low"}
                disabled={!reasoningAvailable}
                onChange={(event) => {
                  reasoningTest.reset();
                  setSelection({
                    primaryModelKey: primary?.key ?? "",
                    fallbackModelKey: fallback?.key ?? null,
                    reasoningEffort: event.target.value as "low" | "medium" | "high",
                    executionBackend: selected?.executionBackend ?? "codex_hub",
                  });
                }}
                className="h-11 w-full rounded-xl border border-[var(--ds-border-default)] bg-[var(--ds-bg-surface)] px-3 disabled:opacity-50"
              >
                <option value="low">Leve — padrão</option>
                <option value="medium">Médio — equilibrado</option>
                <option value="high">Alto</option>
              </select>
              <span className="block text-xs text-[var(--ds-text-muted)]">
                {reasoningAvailable
                  ? "Aplicado somente às tarefas que usam raciocínio homologado."
                  : "Este modelo ainda não foi homologado para raciocínio."}
              </span>
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => saveSelection.mutate()}
                disabled={!canSaveSelection || !reasoningAvailable || saveSelection.isPending}
                className="h-10 rounded-xl bg-emerald-700 px-4 text-sm font-semibold text-white disabled:opacity-50"
              >
                {saveSelection.isPending ? "Salvando…" : "Usar estes modelos"}
              </button>
              <button
                type="button"
                onClick={() => reasoningTest.mutate()}
                disabled={!reasoningTestAvailable || !selectionIsSaved || reasoningTest.isPending}
                className="h-10 rounded-xl border border-emerald-500/40 px-4 text-sm font-semibold text-emerald-200 disabled:opacity-50"
              >
                {selected?.executionBackend === "codex_hub"
                  ? "Teste integrado disponível após homologação"
                  : reasoningTest.isPending ? "Testando raciocínio…" : "Testar raciocínio"}
              </button>
            </div>
            {!selectionIsSaved && (
              <p className="text-xs text-[var(--ds-text-muted)]">Salve a seleção antes de executar o teste.</p>
            )}
            {reasoningTest.data && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 text-sm" role="status">
                <div className="flex items-center gap-2 font-semibold text-emerald-200">
                  <CheckCircle2 size={17} /> Raciocínio confirmado pela OpenAI
                </div>
                <p className="mt-2 text-xs text-[var(--ds-text-secondary)]">
                  {reasoningTest.data.modelId} · esforço {effortLabel[reasoningTest.data.effort]} · {reasoningTest.data.durationMs} ms
                </p>
                <p className="mt-1 text-xs text-[var(--ds-text-muted)]">
                  Modelo exato confirmado, raciocínio interno não exposto e {reasoningTest.data.usage.reasoningTokens ?? 0} tokens de raciocínio registrados.
                </p>
              </div>
            )}
          </>
        )}
      </Card>

      <Card className="space-y-5 p-6">
        <div className="flex items-start gap-3">
          <span className="rounded-xl bg-emerald-500/10 p-2 text-emerald-300"><Database size={20} /></span>
          <div>
            <h2 className="font-semibold">4. Base de conhecimento</h2>
            <p className="text-sm text-[var(--ds-text-secondary)]">O SmartZap indexa e recupera seus documentos pelo Cloudflare AI Search.</p>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-4">
          {[
            ["Prontos", knowledge?.ready ?? 0],
            ["Processando", knowledge?.indexing ?? 0],
            ["Com erro", knowledge?.failed ?? 0],
            ["Total", knowledge?.total ?? 0],
          ].map(([label, value]) => (
            <div key={String(label)} className="rounded-xl border border-[var(--ds-border-subtle)] p-4">
              <strong className="block text-xl">{value}</strong><span className="text-xs text-[var(--ds-text-muted)]">{label}</span>
            </div>
          ))}
        </div>
        <div className={`rounded-xl border p-4 text-sm ${knowledge?.searchReady && (knowledge.ready ?? 0) > 0 ? "border-emerald-500/30 bg-emerald-500/5" : "border-amber-500/30 bg-amber-500/10"}`}>
          <strong>{knowledge?.searchReady && (knowledge.ready ?? 0) > 0
            ? "Base de conhecimento pronta"
            : knowledge?.searchReady
              ? "Adicione um documento para concluir o teste"
              : "Base de conhecimento precisa de atenção"}</strong>
          <p className="mt-1 text-xs text-[var(--ds-text-secondary)]">
            {knowledge?.searchConfigured
              ? `Instância ${knowledge.instanceId}. Embedding ${knowledge.embeddingModel}.`
              : "O AI Search ainda não pôde ser inicializado nesta instalação."}
          </p>
          <p className="mt-1 text-xs text-[var(--ds-text-muted)]">
            {knowledge?.lastUpdatedAt
              ? `Última atualização dos documentos: ${friendlyDate(knowledge.lastUpdatedAt)}.`
              : "Nenhuma sincronização de documento registrada."}
          </p>
          <p className="mt-1 text-xs text-[var(--ds-text-muted)]">
            AI Search e embeddings BGE-M3 consomem os recursos da sua conta Cloudflare e não exigem outra chave.
          </p>
        </div>
      </Card>

      <Card className="space-y-5 p-6">
        <div className="flex items-start gap-3">
          <span className="rounded-xl bg-emerald-500/10 p-2 text-emerald-300"><Zap size={20} /></span>
          <div>
            <h2 className="font-semibold">5. Testar minha IA</h2>
            <p className="text-sm text-[var(--ds-text-secondary)]">
              Valida o caminho escolhido, o modelo e a base de conhecimento em uma única operação.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => diagnostics.mutate()}
          disabled={diagnostics.isPending}
          className="h-11 rounded-xl bg-emerald-700 px-5 text-sm font-semibold text-white disabled:opacity-50"
        >
          {diagnostics.isPending ? "Testando conexão completa…" : "Testar minha IA"}
        </button>
        {diagnostics.data && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 text-sm text-emerald-100" role="status">
            <strong>Geração funcionando</strong>
            <p className="mt-1 text-xs">
              Modelo {diagnostics.data.model}, via {diagnostics.data.transport === "codex_hub" ? "EA Codex Hub" : `Gateway ${diagnostics.data.gateway}`}, respondeu em {diagnostics.data.durationMs} ms.
            </p>
            <p className="mt-1 text-xs">Base de conhecimento: {diagnostics.data.knowledge.ready ? "pronta" : "precisa de atenção"}.</p>
            <p className="mt-1 text-xs">Fonte recuperada: {diagnostics.data.source.documentName}.</p>
          </div>
        )}
        <p className="text-xs text-[var(--ds-text-muted)]">
          O SmartZap usa o EA Codex Hub quando essa opção está ativa. A API OpenAI permanece disponível como alternativa separada.
        </p>
      </Card>
    </div>
  );
}
