import { useEffect } from "react";
import { Link, useLocation } from "react-router";
import {
  ArrowRight,
  Bot,
  ChevronRight,
  Cloud,
  Database,
  Inbox,
  Layers3,
  LockKeyhole,
  MessageCircle,
  MessagesSquare,
  Radio,
  Send,
  ShieldCheck,
  Users,
  Workflow,
  Zap,
} from "lucide-react";

const focus = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173e2a] focus-visible:ring-offset-4 focus-visible:ring-offset-[#f4f7f2]";

const capabilities = [
  {
    icon: Send,
    title: "Campanhas com controle",
    text: "Organize contatos e segmentos, use templates aprovados e acompanhe o avanço de cada envio.",
  },
  {
    icon: Inbox,
    title: "Atendimento em uma caixa de entrada",
    text: "Receba respostas, distribua conversas entre atendentes e mantenha o histórico no mesmo ambiente.",
  },
  {
    icon: Layers3,
    title: "Vários números, uma operação",
    text: "Cadastre canais independentes e escolha o remetente certo para cada campanha ou equipe.",
  },
  {
    icon: Workflow,
    title: "Formulários e automações",
    text: "Crie fluxos, formulários e miniapps conectados à conversa sem depender de uma plataforma fechada.",
  },
  {
    icon: Bot,
    title: "IA opcional, sob sua escolha",
    text: "Conecte seu próprio provedor de IA ou uma integração compatível quando fizer sentido para sua operação.",
  },
  {
    icon: Radio,
    title: "Entrega visível",
    text: "Acompanhe estados de envio, entrega, leitura e falha sem transformar leitura em requisito de funcionamento.",
  },
];

const journey = [
  ["01", "Campanha", "Público e template definidos"],
  ["02", "Enviada", "Processamento controlado"],
  ["03", "Entregue", "Confirmação do WhatsApp"],
  ["04", "Respondida", "Conversa disponível no Inbox"],
];

const englishCopy: Record<string, string> = {
  "SmartZap — WhatsApp sob seu controle": "SmartZap — WhatsApp under your control",
  "SmartZap, início": "SmartZap home",
  "Navegação principal": "Main navigation",
  "Recursos": "Features",
  "Como funciona": "How it works",
  "Acessar": "Sign in",
  "Software autogerenciado": "Self-hosted software",
  "Seu WhatsApp.": "Your WhatsApp.",
  "Sua operação.": "Your operation.",
  "Campanhas, atendimento e automações em uma instalação que fica sob o controle da sua empresa.": "Campaigns, customer service and automations in an installation controlled by your company.",
  "Entrar no SmartZap": "Sign in to SmartZap",
  "Entender o modelo": "Understand the model",
  "Fluxo de uma mensagem": "Message journey",
  "Da intenção à conversa": "From intent to conversation",
  "Campanha": "Campaign",
  "Público e template definidos": "Audience and template selected",
  "Enviada": "Sent",
  "Processamento controlado": "Controlled processing",
  "Entregue": "Delivered",
  "Confirmação do WhatsApp": "WhatsApp confirmation",
  "Respondida": "Replied",
  "Conversa disponível no Inbox": "Conversation available in Inbox",
  "Uma operação inteira": "A complete operation",
  "Não é só um disparador.": "More than a broadcast tool.",
  "O SmartZap reúne o trabalho que começa antes do envio e continua depois da resposta — sem esconder onde os dados e as credenciais ficam.": "SmartZap brings together the work that begins before a message is sent and continues after a reply — without hiding where data and credentials are stored.",
  "Campanhas com controle": "Campaigns with control",
  "Organize contatos e segmentos, use templates aprovados e acompanhe o avanço de cada envio.": "Organize contacts and segments, use approved templates and track every message.",
  "Atendimento em uma caixa de entrada": "Customer service in one inbox",
  "Receba respostas, distribua conversas entre atendentes e mantenha o histórico no mesmo ambiente.": "Receive replies, assign conversations to agents and keep the history in one place.",
  "Vários números, uma operação": "Multiple numbers, one operation",
  "Cadastre canais independentes e escolha o remetente certo para cada campanha ou equipe.": "Register independent channels and choose the right sender for each campaign or team.",
  "Formulários e automações": "Forms and automations",
  "Crie fluxos, formulários e miniapps conectados à conversa sem depender de uma plataforma fechada.": "Create flows, forms and mini apps connected to the conversation without relying on a closed platform.",
  "IA opcional, sob sua escolha": "Optional AI, your choice",
  "Conecte seu próprio provedor de IA ou uma integração compatível quando fizer sentido para sua operação.": "Connect your own AI provider or a compatible integration when it makes sense for your operation.",
  "Entrega visível": "Visible delivery status",
  "Acompanhe estados de envio, entrega, leitura e falha sem transformar leitura em requisito de funcionamento.": "Track sent, delivered, read and failed states without making read receipts a requirement.",
  "Dois modos de conexão": "Two connection modes",
  "Você escolhe como conectar.": "You choose how to connect.",
  "A disponibilidade de cada modo depende da conta, do número e das autorizações concedidas pela Meta.": "Availability depends on the account, phone number and permissions granted by Meta.",
  "Use um número conectado à API oficial do WhatsApp para campanhas e atendimento dentro do SmartZap.": "Use a number connected to the official WhatsApp API for campaigns and customer service in SmartZap.",
  "Coexistência": "Coexistence",
  "Quando elegível, conecte o número mantendo o WhatsApp Business App e acrescente os recursos da plataforma.": "When eligible, connect the number while keeping the WhatsApp Business App and add the platform features.",
  "Arquitetura autogerenciada": "Self-hosted architecture",
  "A instalação é sua. Os dados também.": "Your installation. Your data.",
  "Dados operacionais na infraestrutura Cloudflare da própria instalação.": "Operational data in the installation's own Cloudflare infrastructure.",
  "Credenciais protegidas e não devolvidas ao navegador após o cadastro.": "Credentials are protected and never returned to the browser after registration.",
  "Cada empresa define usuários, atendentes, números e regras da sua operação.": "Each company defines its users, agents, numbers and operating rules.",
  "A Escola de Automação não recebe acesso automático às conversas dos clientes.": "Escola de Automação does not automatically receive access to customer conversations.",
  "Já possui uma instalação?": "Already have an installation?",
  "Continue de onde parou.": "Continue where you left off.",
  "Acessar painel": "Open dashboard",
  "Software autogerenciado de campanhas, atendimento e automações para WhatsApp.": "Self-hosted software for WhatsApp campaigns, customer service and automations.",
  "Informações legais": "Legal information",
  "Privacidade": "Privacy",
  "Termos": "Terms",
  "Excluir dados": "Data deletion",
  "Suporte": "Support",
  "Mantido pela Escola de Automação": "Maintained by Escola de Automação",
};

export default function Landing() {
  const isEnglish = useLocation().pathname.startsWith("/en");
  const t = (text: string) => isEnglish ? (englishCopy[text] ?? text) : text;
  const prefix = isEnglish ? "/en" : "";
  useEffect(() => {
    const previous = document.title;
    const previousLang = document.documentElement.lang;
    document.title = t("SmartZap — WhatsApp sob seu controle");
    document.documentElement.lang = isEnglish ? "en" : "pt-BR";
    return () => { document.title = previous; document.documentElement.lang = previousLang; };
  }, [isEnglish]);

  return (
    <div className="landing-page min-h-screen bg-[#f4f7f2] text-[#122019]">
      <header className="sticky top-0 z-50 border-b border-[#122019]/10 bg-[#f4f7f2]/92 backdrop-blur-xl">
        <div className="mx-auto flex min-h-20 w-full max-w-[1180px] items-center justify-between gap-5 px-5 sm:px-8">
          <Link to={prefix || "/"} className={`flex items-center gap-3 font-semibold tracking-tight ${focus}`} aria-label={t("SmartZap, início")}>
            <span className="flex h-10 w-10 items-center justify-center rounded-[14px] bg-[#173e2a] text-[#d6ffe4] shadow-[3px_3px_0_#f1b84b]">
              <Zap size={20} fill="currentColor" aria-hidden="true" />
            </span>
            <span className="text-xl">SmartZap</span>
          </Link>
          <nav aria-label={t("Navegação principal")} className="flex items-center gap-3">
            <Link to={isEnglish ? "/" : "/en"} lang={isEnglish ? "pt-BR" : "en"} className={`rounded-lg px-2 py-2 text-sm font-semibold ${focus}`}>{isEnglish ? "PT" : "EN"}</Link>
            <a href="#recursos" className={`hidden rounded-lg px-3 py-2 text-sm font-medium hover:bg-[#122019]/5 sm:inline-flex ${focus}`}>{t("Recursos")}</a>
            <a href="#como-funciona" className={`hidden rounded-lg px-3 py-2 text-sm font-medium hover:bg-[#122019]/5 md:inline-flex ${focus}`}>{t("Como funciona")}</a>
            <Link to="/login" className={`landing-action inline-flex min-h-11 items-center gap-2 rounded-full bg-[#173e2a] ps-5 pe-[18px] text-sm font-semibold text-white ${focus}`}>
              {t("Acessar")} <ArrowRight className="translate-x-px" size={16} aria-hidden="true" />
            </Link>
          </nav>
        </div>
      </header>

      <main>
        <section className="relative overflow-hidden border-b border-[#122019]/10">
          <div className="landing-grid absolute inset-0 opacity-45" aria-hidden="true" />
          <div className="relative mx-auto grid w-full max-w-[1180px] gap-12 px-5 py-16 sm:px-8 sm:py-24 lg:grid-cols-[1.05fr_.95fr] lg:items-center lg:py-28">
            <div>
              <p className="landing-hero-enter landing-hero-enter-1 inline-flex items-center gap-2 rounded-full border border-[#173e2a]/20 bg-white/75 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#173e2a]">
                <ShieldCheck size={14} aria-hidden="true" /> {t("Software autogerenciado")}
              </p>
              <h1 className="landing-hero-enter landing-hero-enter-2 mt-6 max-w-3xl text-[clamp(3rem,7vw,6.6rem)] font-semibold leading-[.86] tracking-[-0.065em]">
                {t("Seu WhatsApp.")}<br /><span className="text-[#1b7d49]">{t("Sua operação.")}</span>
              </h1>
              <p className="landing-hero-enter landing-hero-enter-3 mt-8 max-w-xl text-lg leading-8 text-[#405249] sm:text-xl">
                {t("Campanhas, atendimento e automações em uma instalação que fica sob o controle da sua empresa.")}
              </p>
              <div className="landing-hero-enter landing-hero-enter-4 mt-9 flex flex-col gap-3 sm:flex-row">
                <Link to="/login" className={`landing-action inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-[#173e2a] ps-6 pe-[22px] font-semibold text-white ${focus}`}>
                  {t("Entrar no SmartZap")} <ArrowRight className="translate-x-px" size={18} aria-hidden="true" />
                </Link>
                <a href="#como-funciona" className={`landing-action-secondary inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-white/60 ps-6 pe-[22px] font-semibold ${focus}`}>
                  {t("Entender o modelo")} <ChevronRight className="translate-x-px" size={18} aria-hidden="true" />
                </a>
              </div>
            </div>

            <div className="landing-hero-enter landing-hero-enter-5 relative">
              <div className="absolute right-0 -top-8 h-28 w-28 rounded-full bg-[#f1b84b] opacity-75 blur-[1px] md:-right-8" aria-hidden="true" />
              <div className="landing-dark-surface relative overflow-hidden rounded-[28px] bg-[#122019] p-5 text-white sm:p-7">
                <div className="flex items-center justify-between border-b border-white/10 pb-5">
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-[.18em] text-[#a9c5b4]">{t("Fluxo de uma mensagem")}</p>
                    <p className="mt-1 font-semibold">{t("Da intenção à conversa")}</p>
                  </div>
                  <MessagesSquare className="text-[#76df9d]" aria-hidden="true" />
                </div>
                <ol className="mt-3">
                  {journey.map(([number, title, text], index) => (
                    <li key={number} className="grid grid-cols-[44px_1fr_auto] items-center gap-3 border-b border-white/10 py-5 last:border-0">
                      <span className="font-mono text-xs text-[#76df9d]">{number}</span>
                      <span><strong className="block text-sm">{t(title)}</strong><span className="mt-1 block text-xs leading-5 text-[#a9b9b0]">{t(text)}</span></span>
                      <span className={`h-2.5 w-2.5 rounded-full ${index === journey.length - 1 ? "bg-[#f1b84b]" : "bg-[#36c774]"}`} aria-hidden="true" />
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          </div>
        </section>

        <section id="recursos" className="mx-auto w-full max-w-[1180px] px-5 py-20 sm:px-8 sm:py-28">
          <div className="grid gap-6 md:grid-cols-[.8fr_1.2fr] md:items-end">
            <div>
              <p className="font-mono text-xs font-semibold uppercase tracking-[.16em] text-[#1b7d49]">{t("Uma operação inteira")}</p>
              <h2 className="mt-3 text-4xl font-semibold leading-tight tracking-[-.045em] sm:text-5xl">{t("Não é só um disparador.")}</h2>
            </div>
            <p className="max-w-xl text-base leading-7 text-[#526159] md:justify-self-end">{t("O SmartZap reúne o trabalho que começa antes do envio e continua depois da resposta — sem esconder onde os dados e as credenciais ficam.")}</p>
          </div>
          <div className="mt-12 grid gap-px overflow-hidden rounded-[28px] border border-[#122019]/12 bg-[#122019]/12 sm:grid-cols-2 lg:grid-cols-3">
            {capabilities.map(({ icon: Icon, title, text }) => (
              <article key={title} className="landing-capability min-h-60 bg-[#f9fbf8] p-7 sm:p-8">
                <Icon size={24} className="text-[#1b7d49]" aria-hidden="true" />
                <h3 className="mt-10 text-xl font-semibold tracking-tight">{t(title)}</h3>
                <p className="mt-3 text-sm leading-6 text-[#526159]">{t(text)}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="como-funciona" className="bg-[#dfe9e2]">
          <div className="mx-auto grid w-full max-w-[1180px] gap-12 px-5 py-20 sm:px-8 sm:py-28 lg:grid-cols-2 lg:items-start">
            <div>
              <p className="font-mono text-xs font-semibold uppercase tracking-[.16em] text-[#155f39]">{t("Dois modos de conexão")}</p>
              <h2 className="mt-3 text-4xl font-semibold leading-tight tracking-[-.045em] sm:text-5xl">{t("Você escolhe como conectar.")}</h2>
              <p className="mt-5 max-w-lg leading-7 text-[#526159]">{t("A disponibilidade de cada modo depende da conta, do número e das autorizações concedidas pela Meta.")}</p>
            </div>
            <div className="space-y-4">
              <article className="landing-light-surface rounded-[24px] bg-[#f9fbf8] p-7">
                <Cloud className="text-[#1b7d49]" aria-hidden="true" />
                <h3 className="mt-6 text-2xl font-semibold">Cloud API</h3>
                <p className="mt-3 leading-7 text-[#526159]">{t("Use um número conectado à API oficial do WhatsApp para campanhas e atendimento dentro do SmartZap.")}</p>
              </article>
              <article className="landing-dark-card rounded-[24px] bg-[#173e2a] p-7 text-white">
                <MessageCircle className="text-[#76df9d]" aria-hidden="true" />
                <h3 className="mt-6 text-2xl font-semibold">{t("Coexistência")}</h3>
                <p className="mt-3 leading-7 text-[#c4d5ca]">{t("Quando elegível, conecte o número mantendo o WhatsApp Business App e acrescente os recursos da plataforma.")}</p>
              </article>
            </div>
          </div>
        </section>

        <section className="mx-auto w-full max-w-[1180px] px-5 py-20 sm:px-8 sm:py-28">
          <div className="grid gap-12 lg:grid-cols-[1fr_1.05fr] lg:items-center">
            <div className="landing-accent-surface rounded-[28px] bg-[#f1b84b] p-8 sm:p-10">
              <LockKeyhole size={28} aria-hidden="true" />
              <p className="mt-12 font-mono text-xs font-semibold uppercase tracking-[.16em]">{t("Arquitetura autogerenciada")}</p>
              <h2 className="mt-3 text-4xl font-semibold leading-[1.02] tracking-[-.045em]">{t("A instalação é sua. Os dados também.")}</h2>
            </div>
            <div>
              <ul className="space-y-5">
                {[
                  [Database, "Dados operacionais na infraestrutura Cloudflare da própria instalação."],
                  [LockKeyhole, "Credenciais protegidas e não devolvidas ao navegador após o cadastro."],
                  [Users, "Cada empresa define usuários, atendentes, números e regras da sua operação."],
                  [ShieldCheck, "A Escola de Automação não recebe acesso automático às conversas dos clientes."],
                ].map(([Icon, text]) => {
                  const ItemIcon = Icon as typeof Database;
                  return <li key={text as string} className="flex gap-4 border-b border-[#122019]/10 pb-5"><ItemIcon className="mt-0.5 shrink-0 text-[#1b7d49]" size={21} aria-hidden="true" /><span className="leading-7 text-[#405249]">{t(text as string)}</span></li>;
                })}
              </ul>
            </div>
          </div>
        </section>

        <section className="border-y border-[#122019]/10 bg-white">
          <div className="mx-auto flex w-full max-w-[1180px] flex-col items-start justify-between gap-8 px-5 py-16 sm:px-8 md:flex-row md:items-center">
            <div>
              <p className="font-mono text-xs font-semibold uppercase tracking-[.16em] text-[#1b7d49]">{t("Já possui uma instalação?")}</p>
              <h2 className="mt-3 text-3xl font-semibold tracking-[-.04em] sm:text-4xl">{t("Continue de onde parou.")}</h2>
            </div>
            <Link to="/login" className={`landing-action inline-flex min-h-12 items-center gap-2 rounded-full bg-[#173e2a] ps-6 pe-[22px] font-semibold text-white ${focus}`}>
              {t("Acessar painel")} <ArrowRight className="translate-x-px" size={18} aria-hidden="true" />
            </Link>
          </div>
        </section>
      </main>

      <footer className="bg-[#122019] text-[#c4d5ca]">
        <div className="mx-auto grid w-full max-w-[1180px] gap-10 px-5 py-12 sm:px-8 md:grid-cols-[1fr_auto]">
          <div>
            <div className="flex items-center gap-2 font-semibold text-white"><Zap size={18} fill="currentColor" aria-hidden="true" /> SmartZap</div>
            <p className="mt-3 max-w-md text-sm leading-6 text-[#92a69a]">{t("Software autogerenciado de campanhas, atendimento e automações para WhatsApp.")}</p>
          </div>
          <nav aria-label={t("Informações legais")} className="grid grid-cols-2 gap-x-7 gap-y-3 text-sm">
            <Link className="landing-footer-link hover:text-white" to={`${prefix}/privacy`}>{t("Privacidade")}</Link>
            <Link className="landing-footer-link hover:text-white" to={`${prefix}/terms`}>{t("Termos")}</Link>
            <Link className="landing-footer-link hover:text-white" to={`${prefix}/data-deletion`}>{t("Excluir dados")}</Link>
            <Link className="landing-footer-link hover:text-white" to={`${prefix}/support`}>{t("Suporte")}</Link>
          </nav>
        </div>
        <div className="border-t border-white/10 px-5 py-5 text-center font-mono text-[10px] uppercase tracking-[.12em] text-[#88a294]">{t("Mantido pela Escola de Automação")}</div>
      </footer>
    </div>
  );
}
