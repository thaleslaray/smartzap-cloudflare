import { useEffect } from "react";
import { Link, useLocation } from "react-router";

const updatedAt = "19 de setembro de 2026";

function PageShell({ title, intro, children }: {
  title: string;
  intro: string;
  children: React.ReactNode;
}) {
  const pathname = useLocation().pathname;
  useEffect(() => {
    const previous = document.title;
    const previousLang = document.documentElement.lang;
    document.title = `${title} · SmartZap`;
    document.documentElement.lang = "pt-BR";
    return () => { document.title = previous; document.documentElement.lang = previousLang; };
  }, [title]);

  return (
    <div className="premium-app min-h-screen bg-zinc-950 text-zinc-100">
      <header className="border-b border-zinc-800/80">
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-4 px-5 py-5 sm:px-8">
          <Link to="/" className="text-lg font-semibold tracking-tight text-white">
            SmartZap
          </Link>
          <div className="flex items-center gap-5">
            <Link to={`/en${pathname}`} lang="en" className="text-sm font-semibold text-zinc-300 hover:text-white">EN</Link>
            <a
              href="https://escoladeautomacao.com.br/"
              className="text-sm text-emerald-300 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
            >
              Escola de Automação
            </a>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-4xl px-5 py-10 sm:px-8 sm:py-14">
        <p className="text-xs font-medium uppercase tracking-[0.14em] text-emerald-300">
          Informação pública
        </p>
        <h1 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
        <p className="mt-4 max-w-3xl text-base leading-7 text-zinc-300">{intro}</p>
        <p className="mt-3 text-sm text-zinc-500">Última atualização: {updatedAt}.</p>
        <div className="mt-10 space-y-9 text-[15px] leading-7 text-zinc-300">
          {children}
        </div>
      </main>
      <footer className="border-t border-zinc-800/80">
        <nav aria-label="Informações legais" className="mx-auto flex w-full max-w-4xl flex-wrap gap-x-6 gap-y-2 px-5 py-6 text-sm text-zinc-400 sm:px-8">
          <Link className="hover:text-white" to="/privacy">Política de Privacidade</Link>
          <Link className="hover:text-white" to="/terms">Termos de Uso</Link>
          <Link className="hover:text-white" to="/data-deletion">Exclusão de dados</Link>
          <Link className="hover:text-white" to="/support">Suporte</Link>
          <Link className="hover:text-white" to="/login">Acessar o SmartZap</Link>
        </nav>
      </footer>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="text-xl font-semibold text-white">{title}</h2>
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}

function PrivacyPolicy() {
  return (
    <PageShell
      title="Política de Privacidade do SmartZap"
      intro="Esta política explica como dados são tratados no SmartZap, uma ferramenta autogerenciada de atendimento, campanhas e mensuração de resultados no WhatsApp."
    >
      <Section title="Quem controla os dados">
        <p>A empresa que instala e utiliza o SmartZap controla os dados da sua própria operação e define as finalidades de atendimento e comunicação. A Escola de Automação mantém o software e o aplicativo de integração com a Meta, mas não recebe acesso automático ao conteúdo ou às credenciais de instalações autogerenciadas.</p>
        <p>Quando a Escola de Automação operar uma instalação própria ou prestar suporte autorizado que envolva dados, sua atuação e responsabilidade ficam limitadas à finalidade informada e ao acesso concedido.</p>
      </Section>
      <Section title="Dados tratados">
        <ul className="list-disc space-y-2 pl-5">
          <li>identificadores e informações fornecidas pelo contato no WhatsApp, como nome e telefone;</li>
          <li>mensagens e arquivos necessários para prestar atendimento;</li>
          <li>preferências de consentimento, opt-out, tags e histórico operacional;</li>
          <li>dados técnicos de entrega e segurança;</li>
          <li>origem de anúncios Click-to-WhatsApp, incluindo o identificador técnico do clique;</li>
          <li>eventos comerciais registrados por um operador, como lead, lead qualificado ou compra.</li>
        </ul>
      </Section>
      <Section title="Finalidades">
        <p>Usamos esses dados para responder solicitações, prestar atendimento, executar comunicações autorizadas, manter segurança e auditoria, evitar duplicidades e medir resultados de anúncios iniciados no WhatsApp.</p>
        <p>Um clique em anúncio não é tratado como autorização permanente para campanhas futuras. Preferências e pedidos de opt-out continuam sendo respeitados.</p>
      </Section>
      <Section title="Compartilhamento e infraestrutura">
        <p>Os dados podem ser processados pelos serviços necessários à operação, especialmente Meta/WhatsApp e Cloudflare. Para mensuração de anúncios, o SmartZap envia à Meta somente os campos necessários ao evento, sem enviar transcrição, mídia, nome, telefone ou e-mail pela Conversions API for Business Messaging.</p>
      </Section>
      <Section title="Conservação e segurança">
        <p>Os dados são mantidos pelo período necessário às finalidades operacionais e obrigações aplicáveis. O acesso é restrito, identificadores sensíveis são mascarados na interface e registros técnicos não devem conter credenciais.</p>
      </Section>
      <Section title="Seus direitos e contato">
        <p>Você pode solicitar confirmação, acesso, correção, oposição ou exclusão, conforme a legislação aplicável. Primeiro procure a empresa com quem conversou pelo WhatsApp, pois ela controla a própria instalação. Para assuntos do aplicativo SmartZap mantido pela Escola de Automação, use a página pública de suporte.</p>
        <p><Link className="font-medium text-emerald-300 hover:underline" to="/data-deletion">Consulte as instruções de exclusão de dados.</Link></p>
      </Section>
    </PageShell>
  );
}

function DataDeletion() {
  return (
    <PageShell
      title="Solicitação de exclusão de dados"
      intro="Esta página apresenta o procedimento público para pedir a exclusão de dados pessoais tratados pela Escola de Automação no SmartZap."
    >
      <Section title="Como solicitar">
        <ol className="list-decimal space-y-2 pl-5">
          <li>Procure primeiro a empresa com quem você conversou pelo WhatsApp, pois ela controla os dados da própria instalação.</li>
          <li>Para dados de uma operação mantida pela Escola de Automação, acesse a <Link className="text-emerald-300 underline underline-offset-4" to="/support">página de suporte do SmartZap</Link>.</li>
          <li>Use o assunto ou a primeira frase “Exclusão de dados — SmartZap”.</li>
          <li>Informe o número de WhatsApp usado no atendimento e descreva quais dados deseja excluir.</li>
          <li>Responda à verificação de titularidade. Nunca envie senha, token ou código de autenticação.</li>
        </ol>
      </Section>
      <Section title="O que acontece depois">
        <p>A solicitação será analisada e os dados serão excluídos ou anonimizados quando aplicável. Se alguma informação precisar ser preservada por obrigação legal, prevenção a fraude, exercício de direitos ou segurança, você receberá a explicação correspondente pelo canal de atendimento.</p>
      </Section>
      <Section title="Dados da Meta e do WhatsApp">
        <p>A exclusão no SmartZap não apaga automaticamente dados mantidos pela Meta ou pelo WhatsApp sob responsabilidade própria. Para esses dados, também podem ser necessários os controles e canais oferecidos pela Meta.</p>
      </Section>
      <Section title="Acompanhar a solicitação">
        <p>Guarde o protocolo fornecido pelo canal de atendimento. Ele será usado para acompanhar o pedido sem publicar informações pessoais nesta página.</p>
      </Section>
    </PageShell>
  );
}

function TermsOfUse() {
  return (
    <PageShell
      title="Termos de Uso do SmartZap"
      intro="Estes termos regulam o uso do SmartZap e da integração oficial disponibilizada pela Escola de Automação para a WhatsApp Business Platform."
    >
      <Section title="Aceitação e autoridade">
        <p>Ao instalar ou conectar o SmartZap, você declara ter autoridade para agir em nome da empresa, administrar os ativos selecionados e aceitar os termos aplicáveis da Meta, do WhatsApp e da Cloudflare.</p>
      </Section>
      <Section title="Uso permitido">
        <p>O SmartZap deve ser usado para comunicações legítimas, autorizadas e compatíveis com a legislação, com a Política de Mensagens do WhatsApp e com as preferências dos destinatários. Spam, fraude, tentativa de contornar bloqueios e uso de dados sem base válida são proibidos.</p>
      </Section>
      <Section title="Instalação autogerenciada">
        <p>Cada proprietário mantém sua conta Cloudflare, banco, recursos, credenciais e custos de infraestrutura. A Escola de Automação não recebe acesso automático às instalações e não deve ser considerada operadora permanente dos dados armazenados por terceiros.</p>
      </Section>
      <Section title="WhatsApp e serviços externos">
        <p>O funcionamento de mensagens, templates, números, qualidade, limites, cobrança e aprovações depende da Meta e de outros serviços externos. O SmartZap não pode garantir aprovação, entrega ou reversão de restrições impostas por esses provedores.</p>
      </Section>
      <Section title="Responsabilidade do usuário">
        <p>O usuário é responsável por proteger acessos, manter consentimentos e opt-outs, selecionar destinatários corretos, revisar automações e preservar cópias e planos de recuperação adequados à sua operação.</p>
      </Section>
      <Section title="Suspensão e encerramento">
        <p>O acesso à integração pode ser limitado quando necessário para segurança, cumprimento legal ou resposta a violações. O proprietário pode interromper o uso removendo a autorização concedida e seguindo o procedimento aplicável ao seu modo de conexão.</p>
      </Section>
      <Section title="Alterações e contato">
        <p>Estes termos podem ser atualizados para refletir mudanças legais, de segurança ou dos provedores integrados. Dúvidas podem ser enviadas pela <Link className="font-medium text-emerald-300 hover:underline" to="/support">página de suporte</Link>.</p>
      </Section>
    </PageShell>
  );
}

function Support() {
  return (
    <PageShell
      title="Suporte do SmartZap"
      intro="Use estes canais para relatar problemas técnicos, solicitar ajuda com a integração ou exercer direitos relacionados a uma operação mantida pela Escola de Automação."
    >
      <Section title="Contato">
        <p>Envie um e-mail para <a className="font-medium text-emerald-300 hover:underline" href="mailto:owner@example.com">owner@example.com</a> com o assunto “Suporte SmartZap”.</p>
      </Section>
      <Section title="O que informar">
        <ul className="list-disc space-y-2 pl-5">
          <li>URL da instalação e horário aproximado do problema;</li>
          <li>etapa executada e mensagem segura exibida na tela;</li>
          <li>identificadores técnicos não secretos, quando disponíveis;</li>
          <li>captura de tela sem tokens, senhas, códigos ou dados pessoais desnecessários.</li>
        </ul>
      </Section>
      <Section title="O que nunca enviar">
        <p>Não envie access token, App Secret, senha, chave privada, Verify Token, código de autenticação ou arquivo de recuperação. O suporte legítimo não precisa que esses valores sejam enviados por e-mail.</p>
      </Section>
      <Section title="Dados de outra empresa">
        <p>Se sua solicitação diz respeito a uma conversa mantida por outra empresa que utiliza o SmartZap, procure primeiro essa empresa. Cada instalação autogerenciada possui seu próprio responsável e a Escola de Automação não recebe acesso automático a ela.</p>
      </Section>
      <Section title="Recursos úteis">
        <p><Link className="font-medium text-emerald-300 hover:underline" to="/privacy">Política de Privacidade</Link> · <Link className="font-medium text-emerald-300 hover:underline" to="/terms">Termos de Uso</Link> · <Link className="font-medium text-emerald-300 hover:underline" to="/data-deletion">Exclusão de dados</Link></p>
      </Section>
    </PageShell>
  );
}

export default function Legal() {
  const pathname = useLocation().pathname;
  if (pathname === "/data-deletion") return <DataDeletion />;
  if (pathname === "/terms") return <TermsOfUse />;
  if (pathname === "/support") return <Support />;
  return <PrivacyPolicy />;
}
