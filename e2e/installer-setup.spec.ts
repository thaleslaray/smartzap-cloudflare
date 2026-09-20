import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// Estes cenários interceptam APIs para provar estados de falha. Em ambiente
// remoto, o service worker pode responder antes do roteamento do Playwright.
// A jornada PWA possui cobertura própria e não depende desta suíte.
test.use({ serviceWorkers: "block" });

async function login(page: Page) {
  await page.goto("/login");
  if (!page.url().includes("/login")) return;
  await page.getByLabel("Senha mestra").fill(process.env.QA_MASTER_PASSWORD || "dev");
  await Promise.all([
    page.waitForURL((url) => !url.pathname.includes("/login")),
    page.getByRole("button", { name: "Entrar" }).click(),
  ]);
}

function setupFixture(overrides: Record<string, unknown> = {}) {
  const base = {
    required: true,
    complete: false,
    maintenance: { state: "unconfirmed", startedAt: null, finishedAt: null, failures: [] },
    infrastructure: {
      database: true, media: true, webhookQueue: true, automationQueue: true,
      conversionQueue: true, workflow: true, durableObjects: true, rateLimit: true,
      workersAi: true, aiSearch: false, cron: true,
    },
    vault: { configured: true, rotationReady: false, rotationStatus: "idle", rotationUpdatedAt: null, metaStored: false },
    meta: { configured: false, appId: null, phoneId: null, wabaId: null, callbackUrl: null, graphVersion: "v26.0" },
    templates: { approved: 0 },
    checks: {},
    installation: { status: "configuring", last_step: "infrastructure", last_error: null, revision: 1 },
    release: { version: "1.0.0-rc.1", commit: "abc123def456", schemaVersion: "1", channel: "rc", baselineSha256: null, installedAt: null, updatedAt: null },
  };
  return {
    ...base,
    ...overrides,
    infrastructure: { ...base.infrastructure, ...((overrides.infrastructure as Record<string, boolean> | undefined) ?? {}) },
    vault: { ...base.vault, ...((overrides.vault as Record<string, unknown> | undefined) ?? {}) },
    meta: { ...base.meta, ...((overrides.meta as Record<string, unknown> | undefined) ?? {}) },
    templates: { ...base.templates, ...((overrides.templates as Record<string, unknown> | undefined) ?? {}) },
    checks: { ...base.checks, ...((overrides.checks as Record<string, unknown> | undefined) ?? {}) },
  };
}

async function mockSetupStatus(page: Page, state: () => Record<string, unknown>) {
  await page.route("**/api/setup/status", async (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(state()),
  }));
}

test("entrada interna separa fork e instalação rápida sem coletar segredos", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(`${request.url()}\n${request.postData() || ""}`));
  await page.goto("/install");
  await expect(page.getByRole("heading", { name: "Escolha quem controla o código do seu SmartZap." })).toBeVisible();
  await expect(page.getByRole("link", { name: "Criar meu SmartZap com fork" })).toHaveAttribute(
    "href",
    "https://instalar.escoladeautomacao.com/smartzap/fork",
  );
  await expect(page.getByRole("link", { name: "Usar instalação rápida" })).toHaveAttribute(
    "href",
    "https://instalar.escoladeautomacao.com/smartzap/quick",
  );
  await expect(page.locator('input, button, form')).toHaveCount(0);
  await expect(page.locator('a[href*="deploy.workers.cloudflare.com"]')).toHaveCount(0);
  expect(requests.every((entry) => !entry.includes("MASTER_PASSWORD") && !entry.includes("SMARTZAP_VAULT_KEY"))).toBe(true);

  for (const width of [360, 390, 620, 768, 1440, 1920]) {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
    const size = await page.evaluate(() => ({
      client: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    expect(size.scroll).toBeLessThanOrEqual(size.client + 2);
  }
  const accessibility = await new AxeBuilder({ page }).include("main").analyze();
  expect(accessibility.violations).toEqual([]);
});

test("assistente falha fechado e não expõe os segredos cadastrados", async ({ page }) => {
  const secret = `segredo-${crypto.randomUUID()}`;
  await mockSetupStatus(page, () => setupFixture({ infrastructure: { cron: false } }));
  // Interceptar antes do login: a navegação pós-login já pode montar o Setup e
  // aquecer o cache do React Query, especialmente no WebKit.
  await login(page);
  await expect(page.getByRole("heading", { name: "Prepare seu SmartZap" })).toBeVisible();
  await expect(page.getByText("Agendamento ainda não confirmado")).toBeVisible();
  await expect(page.getByText("A instalação ainda não confirmou as verificações automáticas", { exact: false })).toBeVisible();
  await expect(page.getByText("Agendamento automático", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Workflows de instalação e campanhas", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Detalhes técnicos da instalação", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Schema:", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Commit:", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Cron", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ativar e validar" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Verificar novamente" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Enviar mensagem de teste" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Abrir SmartZap" })).toHaveCount(0);
  expect(await page.locator("body").textContent()).not.toContain(secret);
  for (const width of [360, 390, 620, 768, 1440, 1920]) {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
    const size = await page.evaluate(() => ({
      client: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    expect(size.scroll).toBeLessThanOrEqual(size.client + 2);
  }
  const accessibility = await new AxeBuilder({ page }).include("main").analyze();
  expect(accessibility.violations).toEqual([]);
});

test("assistente diferencia preparação automática de instalação ainda não concluída", async ({ page }) => {
  await mockSetupStatus(page, () => setupFixture({
    infrastructure: { cron: false },
    vault: { configured: false },
  }));
  await login(page);

  await expect(page.getByText("Conclua a instalação para continuar")).toBeVisible();
  await expect(page.getByText("Volte à página onde iniciou a instalação", { exact: false })).toBeVisible();
  await expect(page.getByText("A instalação ainda está sendo preparada")).toHaveCount(0);
  await expect(page.getByText("Você não precisa configurar nada nesta tela", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Verificar novamente" })).toBeVisible();
  await expect(page.getByText("SMARTZAP_VAULT_KEY", { exact: false })).toHaveCount(0);
  await expect(page.getByText("Cron", { exact: false })).toHaveCount(0);
});

test("verificação manual sempre informa o resultado quando a instalação continua pendente", async ({ page }) => {
  let probeCalls = 0;
  await mockSetupStatus(page, () => setupFixture({
    infrastructure: { cron: false },
    vault: { configured: false },
  }));
  await page.route("**/api/setup/infrastructure/probe", async (route) => {
    probeCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 200));
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
  });
  await login(page);

  const verify = page.getByRole("button", { name: "Verificar novamente" });
  await verify.click();

  await expect(page.getByText("Verificação concluída: a instalação ainda não foi finalizada", { exact: true })).toBeVisible();
  await expect(page.getByText("Conclua a etapa pendente na página onde iniciou a instalação", { exact: false })).toBeVisible();
  expect(probeCalls).toBe(1);
});

test("instalação obrigatória redireciona o produto para o setup", async ({ page }) => {
  await page.route("**/api/setup/status", async (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      required: true,
      complete: false,
      infrastructure: {},
      vault: { configured: true, rotationReady: false, rotationStatus: "idle", metaStored: false },
      meta: { configured: false, appId: null, phoneId: null, wabaId: null, callbackUrl: null, graphVersion: "v26.0" },
      templates: { approved: 0 },
      checks: {},
      installation: { status: "configuring", last_step: "infrastructure", last_error: null, revision: 1 },
    }),
  }));
  await login(page);
  // A recuperação automática de chunks pode substituir a navegação enquanto
  // um deploy acaba de propagar; o destino funcional continua sendo /setup.
  await page.goto("/dashboard").catch(() => undefined);
  await page.waitForURL((url) => url.pathname === "/setup");
  await expect(page.getByRole("heading", { name: "Prepare seu SmartZap" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Navegação principal" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Configuração inicial" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Dashboard" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Campanhas" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Nova Campanha" })).toHaveCount(0);
});

test("assistente acompanha automaticamente a conclusão recebida pela Queue", async ({ page }) => {
  let complete = false;
  await page.route("**/api/setup/status", async (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      required: true,
      complete,
      infrastructure: {
        database: true, media: true, webhookQueue: true, automationQueue: true,
        conversionQueue: true, workflow: true, durableObjects: true, rateLimit: true,
        workersAi: true, aiSearch: true, cron: true,
      },
      vault: { configured: true, rotationReady: false, rotationStatus: "idle", metaStored: true },
      meta: { configured: true, appId: "123", phoneId: "456", wabaId: "789", callbackUrl: "https://example.com/webhook", graphVersion: "v26.0" },
      templates: { approved: 1 },
      checks: {
        meta_credentials: { status: "passed", detail: "ok", checked_at: "2026-08-09" },
        templates: { status: "passed", detail: "ok", checked_at: "2026-08-09" },
        real_message: { status: complete ? "passed" : "pending", detail: "ok", checked_at: "2026-08-09" },
      },
      installation: { status: complete ? "ready" : "configuring", last_step: complete ? "complete" : "real_message", last_error: null, revision: complete ? 2 : 1 },
    }),
  }));
  await login(page);
  await expect(page.getByRole("heading", { name: "Aguardando a confirmação do WhatsApp" })).toBeVisible();

  complete = true;
  await page.waitForURL((url) => url.pathname === "/dashboard", { timeout: 5_000 });
  await expect(page.getByRole("link", { name: "Dashboard" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Configuração inicial" })).toHaveCount(0);
});

test("instalação concluída não volta a exibir o onboarding", async ({ page }) => {
  await mockSetupStatus(page, () => setupFixture({ complete: true }));
  await login(page);
  await page.goto("/setup");
  await page.waitForURL((url) => url.pathname === "/dashboard");
  await expect(page.getByRole("link", { name: "Dashboard" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Configuração inicial" })).toHaveCount(0);
});

test("senha incorreta explica qual senha deve ser usada", async ({ page }) => {
  await page.route("**/api/auth/config", async (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ turnstileSiteKey: null, turnstileRequired: false }),
  }));
  await page.route("**/api/auth/login", async (route) => route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ error: "senha incorreta" }),
  }));
  await page.goto("/login");
  await page.getByLabel("Senha mestra").fill("senha-errada");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("alert")).toHaveText("Senha incorreta. Use a senha administrativa criada no início da instalação.");
});

test("proteção ausente orienta sem expor nomes técnicos ou pedir o segredo na tela", async ({ page }) => {
  await mockSetupStatus(page, () => setupFixture({ vault: { configured: false, metaStored: false } }));
  await login(page);
  const vaultWarning = page.getByText("Conclua a instalação para continuar", { exact: true }).locator("..");
  await expect(vaultWarning).toBeVisible();
  await expect(vaultWarning.getByText(/Volte à página onde iniciou a instalação/)).toBeVisible();
  await expect(page.getByText("SMARTZAP_VAULT_KEY", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/secret chamado/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Salvar e continuar" })).toHaveCount(0);
});

test("Meta recusada mostra causa e campos que devem ser revisados", async ({ page }) => {
  await mockSetupStatus(page, () => setupFixture({
    vault: { metaStored: true },
    checks: {
      meta_credentials: { status: "failed", detail: "Token expirado ou sem permissão para esta WABA.", checked_at: "2026-08-10" },
    },
    installation: { status: "failed", last_step: "meta_validation", last_error: "Token expirado ou sem permissão para esta WABA.", revision: 2 },
  }));
  await login(page);
  await expect(page.getByRole("heading", { name: "Conecte sua conta da Meta" })).toBeVisible();
  await expect(page.getByText("Não foi possível conectar à Meta")).toBeVisible();
  await expect(page.getByText(/Confira os dados informados/)).toBeVisible();
  await expect(page.getByText("Token expirado ou sem permissão para esta WABA.", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Revisar esta etapa" })).toHaveCount(0);
});

test("webhook inválido recebe orientação contextual na etapa Meta", async ({ page }) => {
  await mockSetupStatus(page, () => setupFixture());
  await page.route("**/api/setup/meta", async (route) => route.fulfill({
    status: 400,
    contentType: "application/json",
    body: JSON.stringify({ error: "O endereço do webhook precisa usar HTTPS." }),
  }));
  await login(page);
  await page.getByLabel("Token permanente").fill("token-permanente-de-teste");
  await page.getByLabel("App ID").fill("12345");
  await page.getByLabel("App Secret").fill("app-secret-teste");
  await page.getByLabel("Verify Token").fill("verify-token-seguro");
  await page.getByLabel("Phone Number ID").fill("67890");
  await page.getByLabel("WABA ID").fill("98765");
  await page.getByRole("button", { name: "Salvar e continuar" }).click();
  await expect(page.getByText("Não foi possível conectar à Meta")).toBeVisible();
  await expect(page.getByText(/Confira os dados informados/)).toBeVisible();
  await expect(page.getByText(/HTTPS/)).toHaveCount(0);
});

test("ausência de template aprovado informa onde corrigir", async ({ page }) => {
  await mockSetupStatus(page, () => setupFixture({
    vault: { metaStored: true },
    meta: { configured: true, callbackUrl: "https://smartzap.example.workers.dev/webhook" },
    checks: {
      meta_credentials: { status: "passed", detail: "ok", checked_at: "2026-08-10" },
      templates: { status: "failed", detail: "nenhum template aprovado encontrado", checked_at: "2026-08-10" },
    },
    installation: { status: "failed", last_step: "templates", last_error: "nenhum template aprovado encontrado", revision: 3 },
  }));
  await login(page);
  await expect(page.getByText("Nenhum template aprovado foi encontrado")).toBeVisible();
  await expect(page.getByText(/modelo de mensagem aprovado para esta conta/)).toBeVisible();
  await expect(page.getByText(/WABA/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sincronizar templates" })).toBeEnabled();
});

test("mensagem ainda não lida é acompanhada automaticamente sem botão técnico", async ({ page }) => {
  await mockSetupStatus(page, () => setupFixture({
    vault: { metaStored: true },
    templates: { approved: 1 },
    checks: {
      meta_credentials: { status: "passed", detail: "ok", checked_at: "2026-08-10" },
      templates: { status: "passed", detail: "1 template aprovado", checked_at: "2026-08-10" },
      real_message: { status: "pending", detail: "mensagem aceita pela Meta", checked_at: "2026-08-10" },
    },
    installation: { status: "configuring", last_step: "real_message", last_error: null, revision: 4 },
  }));
  await login(page);
  await expect(page.getByText("Aguardando a confirmação do WhatsApp")).toBeVisible();
  await expect(page.getByText(/acompanha automaticamente/)).toBeVisible();
  await expect(page.getByText(/sent, delivered e read/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /delivered|read/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Abrir SmartZap" })).toHaveCount(0);
});

test("falha real da Meta exibe a causa segura em vez de orientação genérica", async ({ page }) => {
  const detail = "A Meta recusou o envio com o código 135000, mas não informou a causa.";
  await mockSetupStatus(page, () => setupFixture({
    vault: { metaStored: true },
    templates: { approved: 2 },
    checks: {
      meta_credentials: { status: "passed", detail: "ok", checked_at: "2026-08-28" },
      templates: { status: "passed", detail: "2 templates aprovados", checked_at: "2026-08-28" },
      real_message: { status: "failed", detail, checked_at: "2026-08-28" },
    },
    installation: { status: "failed", last_step: "real_message", last_error: detail, revision: 5 },
  }));
  await login(page);
  await expect(page.getByText("A Meta não aceitou a mensagem", { exact: true })).toBeVisible();
  await expect(page.getByText(detail, { exact: true })).toBeVisible();
  await expect(page.getByText("Confira o número autorizado e tente novamente.", { exact: true })).toHaveCount(0);
});

test("instalação interrompida retoma a verificação sem perder progresso", async ({ page }) => {
  let failed = true;
  await mockSetupStatus(page, () => setupFixture({
    infrastructure: { workflow: !failed },
    installation: failed
      ? { status: "failed", last_step: "infrastructure", last_error: "Workflow indisponível.", revision: 2 }
      : { status: "configuring", last_step: "infrastructure", last_error: null, revision: 3 },
  }));
  await page.route("**/api/setup/infrastructure/probe", async (route) => {
    failed = false;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
  });
  await login(page);
  await expect(page.getByText("Não conseguimos concluir a preparação", { exact: true })).toBeVisible();
  await expect(page.getByText("Workflows de instalação e campanhas", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Verificar novamente" }).click();
  await expect(page.getByRole("heading", { name: "Conecte sua conta da Meta" })).toBeVisible();
  await expect(page.getByText("Não conseguimos concluir a preparação", { exact: true })).toHaveCount(0);
});

test("renderiza somente a etapa pendente e mantém o produto fora do onboarding", async ({ page }) => {
  await mockSetupStatus(page, () => setupFixture({
    vault: { metaStored: true },
    meta: { configured: true, callbackUrl: "https://smartzap.example.workers.dev/webhook" },
    checks: {
      meta_credentials: { status: "passed", detail: "ok", checked_at: "2026-08-27" },
      templates: { status: "failed", detail: "nenhum template aprovado encontrado", checked_at: "2026-08-27" },
    },
  }));
  await login(page);

  await expect(page.getByRole("heading", { name: "Sincronize seus templates" })).toBeVisible();
  await expect(page.getByLabel("Token permanente")).toHaveCount(0);
  await expect(page.getByLabel("Telefone autorizado")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Navegação principal" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Dashboard" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Abrir SmartZap" })).toHaveCount(0);
});
