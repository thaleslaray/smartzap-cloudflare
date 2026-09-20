import { useEffect } from "react";
import { Link, useLocation } from "react-router";

const updatedAt = "September 19, 2026";

function PageShell({ title, intro, children }: { title: string; intro: string; children: React.ReactNode }) {
  useEffect(() => {
    const previousTitle = document.title;
    const previousLang = document.documentElement.lang;
    document.title = `${title} · SmartZap`;
    document.documentElement.lang = "en";
    return () => { document.title = previousTitle; document.documentElement.lang = previousLang; };
  }, [title]);

  return (
    <div className="premium-app min-h-screen bg-zinc-950 text-zinc-100">
      <header className="border-b border-zinc-800/80">
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-4 px-5 py-5 sm:px-8">
          <Link to="/en" className="text-lg font-semibold tracking-tight text-white">SmartZap</Link>
          <div className="flex items-center gap-5">
            <Link to={useLocation().pathname.replace(/^\/en/, "") || "/"} lang="pt-BR" className="text-sm font-semibold text-zinc-300 hover:text-white">PT</Link>
            <a href="https://escoladeautomacao.com.br/" className="text-sm text-emerald-300 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300">Escola de Automação</a>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-4xl px-5 py-10 sm:px-8 sm:py-14">
        <p className="text-xs font-medium uppercase tracking-[0.14em] text-emerald-300">Public information</p>
        <h1 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
        <p className="mt-4 max-w-3xl text-base leading-7 text-zinc-300">{intro}</p>
        <p className="mt-3 text-sm text-zinc-500">Last updated: {updatedAt}.</p>
        <div className="mt-10 space-y-9 text-[15px] leading-7 text-zinc-300">{children}</div>
      </main>
      <footer className="border-t border-zinc-800/80">
        <nav aria-label="Legal information" className="mx-auto flex w-full max-w-4xl flex-wrap gap-x-6 gap-y-2 px-5 py-6 text-sm text-zinc-400 sm:px-8">
          <Link className="hover:text-white" to="/en/privacy">Privacy Policy</Link>
          <Link className="hover:text-white" to="/en/terms">Terms of Use</Link>
          <Link className="hover:text-white" to="/en/data-deletion">Data Deletion</Link>
          <Link className="hover:text-white" to="/en/support">Support</Link>
          <Link className="hover:text-white" to="/login">Sign in to SmartZap</Link>
        </nav>
      </footer>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section><h2 className="text-xl font-semibold text-white">{title}</h2><div className="mt-3 space-y-3">{children}</div></section>;
}

function PrivacyPolicy() {
  return (
    <PageShell title="SmartZap Privacy Policy" intro="This policy explains how data is processed by SmartZap, a self-hosted tool for WhatsApp customer service, campaigns and result measurement.">
      <Section title="Who controls the data">
        <p>The company that installs and uses SmartZap controls the data of its own operation and defines the purposes of customer service and communication. Escola de Automação maintains the software and the Meta integration app, but does not automatically receive access to the content or credentials of self-hosted installations.</p>
        <p>When Escola de Automação operates its own installation or provides authorized support involving data, its role and responsibility are limited to the stated purpose and the access granted.</p>
      </Section>
      <Section title="Data processed">
        <ul className="list-disc space-y-2 pl-5">
          <li>identifiers and information provided by the WhatsApp contact, such as name and phone number;</li>
          <li>messages and files required to provide customer service;</li>
          <li>consent preferences, opt-outs, tags and operational history;</li>
          <li>technical delivery and security data;</li>
          <li>Click-to-WhatsApp ad origin, including the technical click identifier;</li>
          <li>commercial events recorded by an operator, such as lead, qualified lead or purchase.</li>
        </ul>
      </Section>
      <Section title="Purposes">
        <p>We process this data to answer requests, provide customer service, send authorized communications, maintain security and audit trails, prevent duplicates and measure results from ads that initiated a WhatsApp conversation.</p>
        <p>An ad click is not treated as permanent authorization for future campaigns. Preferences and opt-out requests remain respected.</p>
      </Section>
      <Section title="Sharing and infrastructure">
        <p>Data may be processed by services required for the operation, especially Meta/WhatsApp and Cloudflare. For ad measurement, SmartZap sends Meta only the fields required for the event and does not send transcripts, media, names, phone numbers or email addresses through the Conversions API for Business Messaging.</p>
      </Section>
      <Section title="Retention and security"><p>Data is retained for as long as necessary for operational purposes and applicable obligations. Access is restricted, sensitive identifiers are masked in the interface and technical records must not contain credentials.</p></Section>
      <Section title="Your rights and contact">
        <p>You may request confirmation, access, correction, objection or deletion under applicable law. First contact the company you communicated with on WhatsApp, as it controls its own installation. For matters related to the SmartZap app maintained by Escola de Automação, use the public support page.</p>
        <p><Link className="font-medium text-emerald-300 hover:underline" to="/en/data-deletion">See the data deletion instructions.</Link></p>
      </Section>
    </PageShell>
  );
}

function DataDeletion() {
  return (
    <PageShell title="Data Deletion Request" intro="This page describes the public procedure for requesting deletion of personal data processed by Escola de Automação through SmartZap.">
      <Section title="How to submit a request">
        <ol className="list-decimal space-y-2 pl-5">
          <li>First contact the company you communicated with on WhatsApp, as it controls the data in its own installation.</li>
          <li>For data from an operation maintained by Escola de Automação, visit the <Link className="text-emerald-300 underline underline-offset-4" to="/en/support">SmartZap support page</Link>.</li>
          <li>Use “Data deletion — SmartZap” as the subject or first sentence.</li>
          <li>Provide the WhatsApp number used in the conversation and describe the data you want deleted.</li>
          <li>Complete the ownership verification. Never send a password, token or authentication code.</li>
        </ol>
      </Section>
      <Section title="What happens next"><p>The request will be reviewed and the data will be deleted or anonymized when applicable. If information must be retained for legal obligations, fraud prevention, legal claims or security, you will receive an explanation through the support channel.</p></Section>
      <Section title="Meta and WhatsApp data"><p>Deletion from SmartZap does not automatically delete data independently maintained by Meta or WhatsApp. Their own controls and support channels may also be required.</p></Section>
      <Section title="Tracking your request"><p>Keep the reference number provided by the support channel. It will be used to track the request without publishing personal information on this page.</p></Section>
    </PageShell>
  );
}

function TermsOfUse() {
  return (
    <PageShell title="SmartZap Terms of Use" intro="These terms govern the use of SmartZap and the official WhatsApp Business Platform integration provided by Escola de Automação.">
      <Section title="Acceptance and authority"><p>By installing or connecting SmartZap, you represent that you have authority to act on behalf of the company, manage the selected assets and accept the applicable Meta, WhatsApp and Cloudflare terms.</p></Section>
      <Section title="Permitted use"><p>SmartZap must be used for legitimate, authorized communications that comply with the law, the WhatsApp Messaging Policy and recipients' preferences. Spam, fraud, attempts to bypass restrictions and use of data without a valid basis are prohibited.</p></Section>
      <Section title="Self-hosted installation"><p>Each owner maintains its Cloudflare account, database, resources, credentials and infrastructure costs. Escola de Automação does not automatically receive access to installations and must not be considered the permanent operator of data stored by third parties.</p></Section>
      <Section title="WhatsApp and external services"><p>Messaging, templates, phone numbers, quality ratings, limits, billing and approvals depend on Meta and other external services. SmartZap cannot guarantee approval, delivery or reversal of restrictions imposed by those providers.</p></Section>
      <Section title="User responsibilities"><p>Users are responsible for protecting access, maintaining consent and opt-out records, selecting the correct recipients, reviewing automations and maintaining backups and recovery plans appropriate to their operations.</p></Section>
      <Section title="Suspension and termination"><p>Access to the integration may be limited when required for security, legal compliance or response to violations. The owner may stop using the integration by removing the authorization granted and following the procedure applicable to its connection mode.</p></Section>
      <Section title="Changes and contact"><p>These terms may be updated to reflect legal, security or provider changes. Questions may be submitted through the <Link className="font-medium text-emerald-300 hover:underline" to="/en/support">support page</Link>.</p></Section>
    </PageShell>
  );
}

function Support() {
  return (
    <PageShell title="SmartZap Support" intro="Use these channels to report technical issues, request integration assistance or exercise rights related to an operation maintained by Escola de Automação.">
      <Section title="Contact"><p>Email <a className="font-medium text-emerald-300 hover:underline" href="mailto:owner@example.com">owner@example.com</a> with the subject “SmartZap Support”.</p></Section>
      <Section title="What to include">
        <ul className="list-disc space-y-2 pl-5"><li>installation URL and approximate time of the issue;</li><li>the step performed and the safe error message shown on screen;</li><li>non-secret technical identifiers, when available;</li><li>a screenshot without tokens, passwords, codes or unnecessary personal data.</li></ul>
      </Section>
      <Section title="What never to send"><p>Do not send an access token, App Secret, password, private key, Verify Token, authentication code or recovery file. Legitimate support does not require these values by email.</p></Section>
      <Section title="Data controlled by another company"><p>If your request concerns a conversation maintained by another company using SmartZap, contact that company first. Each self-hosted installation has its own controller and Escola de Automação does not automatically receive access to it.</p></Section>
      <Section title="Useful resources"><p><Link className="font-medium text-emerald-300 hover:underline" to="/en/privacy">Privacy Policy</Link> · <Link className="font-medium text-emerald-300 hover:underline" to="/en/terms">Terms of Use</Link> · <Link className="font-medium text-emerald-300 hover:underline" to="/en/data-deletion">Data Deletion</Link></p></Section>
    </PageShell>
  );
}

export default function LegalEn() {
  const pathname = useLocation().pathname;
  if (pathname === "/en/data-deletion") return <DataDeletion />;
  if (pathname === "/en/terms") return <TermsOfUse />;
  if (pathname === "/en/support") return <Support />;
  return <PrivacyPolicy />;
}
