import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import {
  CheckCircle2,
  Cloud,
  KeyRound,
  MessageCircle,
  RefreshCw,
  Send,
  Webhook,
} from "lucide-react";
import { api } from "../lib/api";
import { Button, Card, PageError, inputClass } from "../components/ui";

type SetupCheck = {
  status: "pending" | "passed" | "failed";
  detail: string | null;
  checked_at: string;
};

type SetupStatus = {
  infrastructure: Record<string, boolean>;
  maintenance?: { state: "healthy" | "waiting" | "delayed" | "failed" | "unconfirmed"; startedAt: string | null; finishedAt: string | null; failures: string[] };
  vault: {
    configured: boolean;
    rotationReady: boolean;
    rotationStatus: "idle" | "rotating" | "awaiting_promotion";
    rotationUpdatedAt: string | null;
    metaStored: boolean;
  };
  meta: {
    configured: boolean;
    appId: string | null;
    phoneId: string | null;
    wabaId: string | null;
    callbackUrl: string | null;
    graphVersion: string;
  };
  templates: { approved: number };
  checks: Record<string, SetupCheck>;
  installation: {
    status: "configuring" | "ready" | "failed";
    last_step: string;
    last_error: string | null;
    revision: number;
  } | null;
  required: boolean;
  complete: boolean;
  healthy?: boolean;
};

type StepId = "prepare" | "meta" | "webhook" | "templates" | "message" | "complete";

type PreparationFeedback = {
  tone: "warning" | "success";
  title: string;
  detail: string;
};

const emptyMeta = {
  token: "",
  appId: "",
  appSecret: "",
  verifyToken: "",
  phoneId: "",
  wabaId: "",
  graphVersion: "v26.0",
};

const requiredInfrastructure = [
  "database",
  "media",
  "webhookQueue",
  "automationQueue",
  "conversionQueue",
  "workflow",
  "durableObjects",
  "rateLimit",
  "cron",
] as const;

const steps: Array<{ id: Exclude<StepId, "complete">; label: string }> = [
  { id: "prepare", label: "Preparar" },
  { id: "meta", label: "Conectar Meta" },
  { id: "webhook", label: "Receber mensagens" },
  { id: "templates", label: "Sincronizar" },
  { id: "message", label: "Confirmar envio" },
];

function errorMessage(error: unknown): string | null {
  return error instanceof Error ? error.message : null;
}

function InlineNotice({
  title,
  children,
  tone = "warning",
}: {
  title: string;
  children: ReactNode;
  tone?: "warning" | "error" | "success" | "neutral";
}) {
  const styles = {
    warning: "border-amber-500/25 bg-amber-500/[0.07] text-amber-100",
    error: "border-red-500/25 bg-red-500/[0.07] text-red-100",
    success: "border-emerald-400/25 bg-emerald-400/[0.07] text-emerald-100",
    neutral: "border-white/10 bg-white/[0.03] text-zinc-200",
  }[tone];
  return (
    <div className={`rounded-xl border p-4 text-sm ${styles}`} role={tone === "error" ? "alert" : "status"}>
      <p className="font-semibold">{title}</p>
      <div className="mt-1 leading-relaxed text-[#b4b4bb]">{children}</div>
    </div>
  );
}

function StepHeader({
  icon,
  eyebrow,
  title,
  description,
}: {
  icon: ReactNode;
  eyebrow: string;
  title: string;
  description: string;
}) {
  return (
    <div className="flex items-start gap-4">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-primary-400/20 bg-primary-400/10 text-primary-400">
        {icon}
      </span>
      <div className="min-w-0">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#86efac]">{eyebrow}</p>
        <h2 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-50">{title}</h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[#b4b4bb]">{description}</p>
      </div>
    </div>
  );
}

function SetupProgress({ activeStep }: { activeStep: StepId }) {
  const activeIndex = activeStep === "complete"
    ? steps.length
    : Math.max(0, steps.findIndex((step) => step.id === activeStep));
  const completed = activeStep === "complete" ? steps.length : activeIndex;
  const percent = activeStep === "complete" ? 100 : Math.max(8, (activeIndex / steps.length) * 100);
  const currentLabel = activeStep === "complete" ? "Tudo pronto" : steps[activeIndex]?.label;

  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.025] px-5 py-4" aria-label="Progresso da configuração">
      <div className="flex items-center justify-between gap-4 text-sm">
        <span className="font-medium text-zinc-200">
          {activeStep === "complete" ? "5 de 5 etapas concluídas" : `Etapa ${activeIndex + 1} de ${steps.length}`}
        </span>
        <span className="text-zinc-500">{currentLabel}</span>
      </div>
      <div
        className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/[0.07]"
        role="progressbar"
        aria-label="Progresso da configuração"
        aria-valuemin={0}
        aria-valuemax={steps.length}
        aria-valuenow={completed}
        aria-valuetext={activeStep === "complete" ? "Configuração concluída" : `${completed} de ${steps.length} etapas concluídas`}
      >
        <div className="h-full rounded-full bg-primary-400 transition-[width] duration-300 ease-out" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

export default function Setup() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const status = useQuery({
    queryKey: ["setup-status"],
    queryFn: () => api<SetupStatus>("/api/setup/status"),
    refetchInterval: (query) => query.state.data?.complete ? false : 3_000,
  });
  const [meta, setMeta] = useState(emptyMeta);
  const [test, setTest] = useState({ phone: "", templateName: "hello_world", language: "en_US", authorized: false });
  const [preparationFeedback, setPreparationFeedback] = useState<PreparationFeedback | null>(null);
  const refresh = () => Promise.all([
    client.invalidateQueries({ queryKey: ["setup-status"] }),
    client.invalidateQueries({ queryKey: ["setup-gate"] }),
  ]);

  const saveMeta = useMutation({
    mutationFn: () => api<{ callbackUrl: string }>("/api/setup/meta", { method: "PUT", body: JSON.stringify(meta) }),
    onSuccess: () => { setMeta(emptyMeta); void refresh(); },
  });
  const configureWebhook = useMutation({
    mutationFn: () => api<{ callbackUrl: string }>("/api/setup/meta/webhook/configure", { method: "POST" }),
    onSuccess: refresh,
  });
  const validateMeta = useMutation({
    mutationFn: () => api("/api/setup/meta/validate", { method: "POST" }),
    onSuccess: refresh,
  });
  const probeInfrastructure = useMutation({
    mutationFn: () => api("/api/setup/infrastructure/probe", { method: "POST" }),
    onMutate: () => setPreparationFeedback(null),
    onSuccess: async () => {
      await refresh();
      const next = client.getQueryData<SetupStatus>(["setup-status"]);
      const nextInfrastructureReady = requiredInfrastructure.every(
        (key) => next?.infrastructure[key] === true,
      );
      const nextVaultReady = Boolean(next?.vault.configured)
        && next?.vault.rotationStatus === "idle";

      if (nextInfrastructureReady && nextVaultReady) {
        setPreparationFeedback({
          tone: "success",
          title: "Preparação confirmada",
          detail: "Tudo certo por aqui. Vamos continuar para a próxima etapa.",
        });
        return;
      }

      if (!next?.vault.configured) {
        setPreparationFeedback({
          tone: "warning",
          title: "Verificação concluída: a instalação ainda não foi finalizada",
          detail: "Conclua a etapa pendente na página onde iniciou a instalação e tente novamente.",
        });
        return;
      }

      setPreparationFeedback({
        tone: "warning",
        title: "Verificação concluída: ainda estamos preparando o SmartZap",
        detail: "Aguarde alguns instantes e tente novamente. Seu progresso foi preservado.",
      });
    },
  });
  const sync = useMutation({
    mutationFn: () => api("/api/setup/templates/sync", { method: "POST" }),
    onSuccess: refresh,
  });
  const send = useMutation({
    mutationFn: () => api("/api/setup/test-message", { method: "POST", body: JSON.stringify(test) }),
    onSuccess: refresh,
  });
  const complete = useMutation({
    mutationFn: () => api("/api/setup/complete", { method: "POST" }),
    onSuccess: refresh,
  });

  useEffect(() => {
    if (!status.data?.required || !status.data.complete) return;
    void client.invalidateQueries({ queryKey: ["setup-gate"] }).then(() => navigate("/", { replace: true }));
  }, [client, navigate, status.data?.complete, status.data?.required]);

  if (status.isLoading) {
    return (
      <div className="mx-auto flex min-h-[55dvh] w-full max-w-[760px] items-center justify-center" role="status">
        <div className="text-center">
          <RefreshCw className="mx-auto animate-spin text-primary-400" size={24} aria-hidden="true" />
          <p className="mt-4 text-sm text-zinc-400">Verificando sua instalação…</p>
        </div>
      </div>
    );
  }
  if (!status.data) return <PageError message={errorMessage(status.error) ?? undefined} onRetry={() => status.refetch()} />;

  const data = status.data;
  const missingInfrastructure = requiredInfrastructure.filter((key) => data.infrastructure[key] !== true);
  const infraReady = missingInfrastructure.length === 0;
  const metaCheck = data.checks.meta_credentials;
  const templatesCheck = data.checks.templates;
  const messageCheck = data.checks.real_message;
  const vaultReady = data.vault.configured && data.vault.rotationStatus === "idle";
  const metaSaved = data.vault.metaStored || data.meta.configured;

  const activeStep: StepId = !infraReady || !vaultReady
    ? "prepare"
    : !metaSaved || metaCheck?.status === "failed"
      ? "meta"
      : metaCheck?.status !== "passed"
        ? "webhook"
        : templatesCheck?.status !== "passed"
          ? "templates"
          : messageCheck?.status !== "passed"
            ? "message"
            : "complete";

  const metaProblem = errorMessage(saveMeta.error)
    ?? errorMessage(configureWebhook.error)
    ?? errorMessage(validateMeta.error)
    ?? (metaCheck?.status === "failed" ? "connection_failed" : null);
  const templateProblem = errorMessage(sync.error)
    ?? (templatesCheck?.status === "failed" ? "templates_unavailable" : null);
  const messageProblem = errorMessage(send.error)
    ?? (messageCheck?.status === "failed" ? messageCheck.detail : null);
  const infrastructureProblem = errorMessage(probeInfrastructure.error);
  const completeProblem = errorMessage(complete.error);

  return (
    <div className="mx-auto w-full max-w-[760px] pb-16">
      <header className="mb-7 text-center sm:text-left">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#86efac]">Configuração guiada</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-[-0.03em] text-zinc-50 sm:text-4xl">Prepare seu SmartZap</h1>
        <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-zinc-400 sm:mx-0">
          Uma etapa por vez. O progresso é salvo automaticamente e o aplicativo será liberado somente quando tudo estiver confirmado.
        </p>
      </header>

      <SetupProgress activeStep={activeStep} />

      <div className="mt-6">
              {data.maintenance && (
                <InlineNotice title={{ healthy: "Manutenção automática funcionando", waiting: "Agendamento confirmado", delayed: "Manutenção automática atrasada", failed: "A manutenção automática encontrou uma falha", unconfirmed: "Agendamento ainda não confirmado" }[data.maintenance.state]} tone={data.infrastructure.cron ? "neutral" : "warning"}>
                  {data.maintenance.state === "healthy" ? "A última manutenção foi concluída."
                    : data.maintenance.state === "waiting" ? "Aguardando a primeira execução. Você pode continuar a configuração."
                    : data.maintenance.state === "failed" ? "A execução começou, mas nem todas as tarefas foram concluídas. Verifique novamente; se persistir, consulte os registros de execução na Cloudflare ou o suporte."
                    : "Na Cloudflare, abra seu SmartZap → Configurações → Cron Triggers e confira o agendamento */15 * * * *. Se ele existir, consulte os registros de execução; não crie outro agendamento."}
                  {data.maintenance.startedAt && <p>Último início: {new Date(data.maintenance.startedAt).toLocaleString("pt-BR")}</p>}
                  {data.maintenance.finishedAt && <p>Último término: {new Date(data.maintenance.finishedAt).toLocaleString("pt-BR")}</p>}
                  {data.maintenance.failures?.length > 0 && <p>Etapas com problema: {data.maintenance.failures.join("; ")}.</p>}
                  <Button type="button" loading={probeInfrastructure.isPending} onClick={() => probeInfrastructure.mutate()} className="mt-3">Verificar novamente</Button>
                </InlineNotice>
              )}
      </div>

      <section key={activeStep} className="setup-step-enter mt-6" aria-live="polite">
        {activeStep === "prepare" && (
          <Card className="p-5 sm:p-7" id="setup-infrastructure">
            <StepHeader
              icon={<Cloud size={22} aria-hidden="true" />}
              eyebrow="Etapa 1"
              title="Preparando seu SmartZap"
              description={data.infrastructure.cron
                ? "Estamos concluindo os últimos ajustes para deixar tudo pronto. Isso acontece automaticamente."
                : "Confira o diagnóstico da manutenção acima e siga a orientação indicada. Depois, verifique novamente."}
            />
            <div className="mt-6 space-y-4">
              {!data.vault.configured && (
                <InlineNotice title="Conclua a instalação para continuar" tone="warning">
                  Volte à página onde iniciou a instalação e conclua a etapa pendente. Depois, retorne aqui e verifique novamente.
                </InlineNotice>
              )}
              {data.vault.configured && !infraReady && data.infrastructure.cron && (
                <InlineNotice title="A instalação ainda está sendo preparada" tone="neutral">
                  Você não precisa configurar nada nesta tela. Aguarde alguns instantes; o SmartZap verifica tudo automaticamente.
                </InlineNotice>
              )}
              {data.vault.configured && data.vault.rotationStatus !== "idle" && (
                <InlineNotice title="A proteção das credenciais está sendo atualizada" tone="neutral">
                  Aguarde a conclusão para continuar. Suas informações permanecem protegidas durante todo o processo.
                </InlineNotice>
              )}
              {data.installation?.status === "failed" && (
                <InlineNotice title="Não conseguimos concluir a preparação" tone="error">
                  Seu progresso foi preservado. Tente novamente; se o problema continuar, procure o suporte.
                </InlineNotice>
              )}
              {infrastructureProblem && (
                <InlineNotice title="Não conseguimos verificar a instalação" tone="error">
                  Confira sua conexão e tente novamente. Seu progresso foi preservado.
                </InlineNotice>
              )}
              {preparationFeedback && (
                <InlineNotice title={preparationFeedback.title} tone={preparationFeedback.tone}>
                  {preparationFeedback.detail}
                </InlineNotice>
              )}
              <Button type="button" loading={probeInfrastructure.isPending} onClick={() => probeInfrastructure.mutate()} className="w-full sm:w-auto">
                {probeInfrastructure.isPending ? "Verificando…" : "Verificar novamente"}
              </Button>
            </div>
          </Card>
        )}

        {activeStep === "meta" && (
          <Card className="p-5 sm:p-7" id="setup-meta">
            <StepHeader
              icon={<KeyRound size={22} aria-hidden="true" />}
              eyebrow="Etapa 2"
              title="Conecte sua conta da Meta"
              description="Informe os dados da sua conta do WhatsApp Business. Eles serão protegidos e não voltarão a aparecer nesta tela."
            />
            <form className="mt-7 space-y-5" onSubmit={(event) => { event.preventDefault(); saveMeta.mutate(); }}>
              <div>
                <label className="mb-2 block text-sm text-zinc-300" htmlFor="setup-token">Token permanente</label>
                <input id="setup-token" className={inputClass} type="password" autoComplete="off" value={meta.token} onChange={(event) => setMeta({ ...meta, token: event.target.value })} required />
              </div>
              <div className="grid gap-5 sm:grid-cols-2">
                <div>
                  <label className="mb-2 block text-sm text-zinc-300" htmlFor="setup-app-id">App ID</label>
                  <input id="setup-app-id" className={inputClass} value={meta.appId} onChange={(event) => setMeta({ ...meta, appId: event.target.value })} required />
                </div>
                <div>
                  <label className="mb-2 block text-sm text-zinc-300" htmlFor="setup-app-secret">App Secret</label>
                  <input id="setup-app-secret" className={inputClass} type="password" autoComplete="off" value={meta.appSecret} onChange={(event) => setMeta({ ...meta, appSecret: event.target.value })} required />
                </div>
                <div>
                  <label className="mb-2 block text-sm text-zinc-300" htmlFor="setup-verify-token">Verify Token</label>
                  <input id="setup-verify-token" className={inputClass} type="password" autoComplete="off" value={meta.verifyToken} onChange={(event) => setMeta({ ...meta, verifyToken: event.target.value })} required />
                </div>
                <div>
                  <label className="mb-2 block text-sm text-zinc-300" htmlFor="setup-phone-id">Phone Number ID</label>
                  <input id="setup-phone-id" className={inputClass} value={meta.phoneId} onChange={(event) => setMeta({ ...meta, phoneId: event.target.value })} required />
                </div>
                <div>
                  <label className="mb-2 block text-sm text-zinc-300" htmlFor="setup-waba-id">WABA ID</label>
                  <input id="setup-waba-id" className={inputClass} value={meta.wabaId} onChange={(event) => setMeta({ ...meta, wabaId: event.target.value })} required />
                </div>
              </div>
              {metaProblem && (
                <InlineNotice title="Não foi possível conectar à Meta" tone="error">
                  Confira os dados informados e tente novamente. Se o problema continuar, valide o acesso da conta no painel da Meta.
                </InlineNotice>
              )}
              <Button type="submit" loading={saveMeta.isPending} className="w-full sm:w-auto">Salvar e continuar</Button>
            </form>
          </Card>
        )}

        {activeStep === "webhook" && (
          <Card className="p-5 sm:p-7" id="setup-webhook">
            <StepHeader
              icon={<Webhook size={22} aria-hidden="true" />}
              eyebrow="Etapa 3"
              title="Ative o recebimento de mensagens"
              description="O SmartZap fará a configuração necessária e confirmará automaticamente se a conta pode receber mensagens."
            />
            <div className="mt-7 space-y-4">
              {metaCheck?.status === "pending" && (
                <InlineNotice title="Validando a conexão" tone="neutral">Isso costuma levar apenas alguns segundos. Esta tela verifica o resultado automaticamente.</InlineNotice>
              )}
              {metaProblem && <InlineNotice title="Não foi possível ativar o recebimento" tone="error">Confira o acesso da conta e tente novamente.</InlineNotice>}
              <div className="flex flex-col gap-3 sm:flex-row">
                <Button type="button" loading={configureWebhook.isPending} onClick={() => configureWebhook.mutate()}>Ativar recebimento</Button>
                <Button type="button" variant="secondary" loading={validateMeta.isPending} onClick={() => validateMeta.mutate()}>Verificar novamente</Button>
              </div>
            </div>
          </Card>
        )}

        {activeStep === "templates" && (
          <Card className="p-5 sm:p-7" id="setup-templates">
            <StepHeader
              icon={<RefreshCw size={22} aria-hidden="true" />}
              eyebrow="Etapa 4"
              title="Sincronize seus templates"
              description="Vamos importar os templates aprovados na sua conta para que o primeiro envio possa ser confirmado."
            />
            <div className="mt-7 space-y-4">
              {templateProblem && (
                <InlineNotice title="Nenhum template aprovado foi encontrado" tone="error">
                  Confirme na Meta se existe um modelo de mensagem aprovado para esta conta e tente novamente.
                </InlineNotice>
              )}
              {data.templates.approved > 0 && (
                <InlineNotice title={`${data.templates.approved} template(s) encontrado(s)`} tone="success">A lista está pronta para ser confirmada.</InlineNotice>
              )}
              <Button type="button" loading={sync.isPending} onClick={() => sync.mutate()} className="w-full sm:w-auto">Sincronizar templates</Button>
            </div>
          </Card>
        )}

        {activeStep === "message" && (
          <Card className="p-5 sm:p-7" id="setup-message">
            <StepHeader
              icon={<MessageCircle size={22} aria-hidden="true" />}
              eyebrow="Etapa 5"
              title={messageCheck?.status === "pending" ? "Aguardando a confirmação do WhatsApp" : "Confirme uma mensagem real"}
              description={messageCheck?.status === "pending"
                ? "A mensagem já foi aceita. Agora vamos confirmar a entrega. A confirmação de leitura é opcional."
                : "Envie somente para um número que autorizou este teste. A entrega confirma a conexão; a leitura é opcional."}
            />
            {messageCheck?.status === "pending" ? (
              <div className="mt-7">
                <InlineNotice title="Acompanhamento automático" tone="neutral">
                  O SmartZap acompanha automaticamente até confirmar a entrega. A leitura pode estar desativada no WhatsApp do destinatário e não impede a conclusão.
                </InlineNotice>
                <Button type="button" variant="secondary" className="mt-4 w-full sm:w-auto" onClick={() => status.refetch()}>Verificar agora</Button>
              </div>
            ) : (
              <form className="mt-7 space-y-5" onSubmit={(event) => { event.preventDefault(); send.mutate(); }}>
                <div>
                  <label className="mb-2 block text-sm text-zinc-300" htmlFor="setup-phone">Telefone autorizado</label>
                  <input id="setup-phone" className={inputClass} inputMode="tel" placeholder="+55…" value={test.phone} onChange={(event) => setTest({ ...test, phone: event.target.value })} required />
                </div>
                <div className="grid gap-5 sm:grid-cols-2">
                  <div>
                    <label className="mb-2 block text-sm text-zinc-300" htmlFor="setup-template">Template</label>
                    <input id="setup-template" className={inputClass} value={test.templateName} onChange={(event) => setTest({ ...test, templateName: event.target.value })} required />
                  </div>
                  <div>
                    <label className="mb-2 block text-sm text-zinc-300" htmlFor="setup-language">Idioma</label>
                    <input id="setup-language" className={inputClass} value={test.language} onChange={(event) => setTest({ ...test, language: event.target.value })} required />
                  </div>
                </div>
                <label className="flex items-start gap-3 text-sm leading-relaxed text-zinc-400">
                  <input type="checkbox" className="mt-1 size-4 accent-emerald-400" checked={test.authorized} onChange={(event) => setTest({ ...test, authorized: event.target.checked })} />
                  Confirmo que este número autorizou a mensagem de teste.
                </label>
                {messageProblem && (
                  <InlineNotice title="A Meta não aceitou a mensagem" tone="error">
                    {messageProblem === "message_unconfirmed"
                      ? "Confira o número autorizado e tente novamente."
                      : messageProblem}
                  </InlineNotice>
                )}
                <Button type="submit" loading={send.isPending} disabled={!test.authorized} className="w-full gap-2 sm:w-auto">
                  <Send size={17} aria-hidden="true" />
                  Enviar mensagem de teste
                </Button>
              </form>
            )}
          </Card>
        )}

        {activeStep === "complete" && (
          <Card className="border-primary-400/25 bg-primary-400/[0.04] p-6 text-center sm:p-9" id="setup-complete">
            <span className="mx-auto flex size-14 items-center justify-center rounded-full border border-primary-400/25 bg-primary-400/10 text-primary-400">
              <CheckCircle2 size={30} aria-hidden="true" />
            </span>
            <h2 className="mt-5 text-2xl font-semibold tracking-tight text-zinc-50">Seu SmartZap está pronto</h2>
            <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-zinc-400">
              Sua conta, seus modelos de mensagem e um envio real foram confirmados. Ao continuar, o painel completo será liberado.
            </p>
            <p className="mt-3 text-sm text-zinc-400">{messageCheck?.detail}</p>
            {completeProblem && <div className="mt-5 text-left"><InlineNotice title="Não foi possível finalizar" tone="error">Tente novamente. Seu progresso foi preservado.</InlineNotice></div>}
            <Button type="button" loading={complete.isPending} onClick={() => complete.mutate()} className="mt-6 w-full sm:w-auto">Abrir SmartZap</Button>
          </Card>
        )}
      </section>

    </div>
  );
}
