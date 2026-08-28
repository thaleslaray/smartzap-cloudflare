import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

test.use({ serviceWorkers: "block" });

const principal = {
  key: "openai:openai/gpt-5.6-sol",
  provider: "openai" as const,
  modelId: "openai/gpt-5.6-sol",
  displayName: "GPT-5.6 Sol — OpenAI",
  capabilities: ["TEXT_BASIC", "GROUNDING", "REASONING"],
  status: "available",
  lastHomologatedAt: "2026-08-24T12:01:00.000Z",
  costTier: "high",
};

const economico = {
  ...principal,
  key: "openai:openai/gpt-5.6-mini",
  modelId: "openai/gpt-5.6-mini",
  displayName: "GPT-5.6 Mini — OpenAI",
  costTier: "low",
};

async function login(page: Page) {
  await page.goto("/login");
  if (!page.url().includes("/login")) return;
  await page.getByLabel("Senha mestra").fill("dev");
  await Promise.all([
    page.waitForURL((url) => !url.pathname.includes("/login")),
    page.getByRole("button", { name: "Entrar" }).click(),
  ]);
}

async function mockSetup(page: Page) {
  await page.route("**/api/setup/status", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ required: false, complete: true }),
  }));
}

async function mockAi(page: Page, configured = true) {
  await mockSetup(page);
  await page.route("**/api/settings/codex-hub", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ configured: false, status: "not_installed" }),
  }));
  await page.route("**/api/settings/ai-providers", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      mode: "byok",
      providers: [{
        provider: "openai",
        configured,
        fingerprint: configured ? "sha256:1234…abcd" : null,
        validatedAt: configured ? "2026-08-24T12:00:00.000Z" : null,
      }],
    }),
  }));
  await page.route("**/api/settings/ai-models", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      models: configured ? [principal, economico] : [],
      codexModelKeys: [],
      codexCatalogStatus: "not_installed",
      selection: {
        primaryModelKey: principal.key,
        fallbackModelKey: null,
        reasoningEffort: "low",
        executionBackend: "openai_byok",
      },
      alerts: [],
      gateway: {
        id: "smartzap-staging",
        billingMode: "byok",
        requiresProviderKeys: true,
        codexHubConfigured: false,
      },
    }),
  }));
  await page.route("**/api/settings/health", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      knowledge: {
        searchConfigured: true,
        searchReady: true,
        instanceId: "smartzap-knowledge-v2",
        embeddingModel: "@cf/baai/bge-m3",
        actualEmbeddingModel: "@cf/baai/bge-m3",
        status: "ready",
        total: 3,
        ready: 2,
        indexing: 1,
        failed: 0,
      },
    }),
  }));
}

test("exibe os cinco blocos da configuração atual", async ({ page }) => {
  await mockAi(page);
  await login(page);
  await page.goto("/settings/ai");

  await expect(page.getByRole("heading", { name: "Configure sua IA" })).toBeVisible();
  for (const title of [
    "1. Codex da assinatura",
    "2. API OpenAI — alternativa opcional",
    "3. Escolher execução e modelo",
    "4. Base de conhecimento",
    "5. Testar minha IA",
  ]) await expect(page.getByRole("heading", { name: title })).toBeVisible();

  await expect(page.getByText(/Saldo do AI Gateway/i)).toHaveCount(0);
  await expect(page.getByText(/Gemini/i)).toHaveCount(0);
  await expect(page.getByText(/Anthropic/i)).toHaveCount(0);
  await expect(page.getByText("@cf/baai/bge-m3", { exact: false })).toBeVisible();

  for (const width of [360, 390, 620, 768, 1440, 1920]) {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
    const dimensions = await page.evaluate(() => ({
      client: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.client + 2);
  }
  const accessibility = await new AxeBuilder({ page }).include("main").analyze();
  expect(accessibility.violations).toEqual([]);
});

test("salva e valida a chave sem reexibi-la", async ({ page }) => {
  await mockAi(page, false);
  let submitted: unknown;
  await page.route("**/api/settings/ai-providers/openai/credentials", async (route) => {
    submitted = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ provider: "openai", configured: true, fingerprint: "sha256:5678…efgh" }),
    });
  });
  await login(page);
  await page.goto("/settings/ai");
  const key = ["sk", "fixture-never-render-again-1234567890"].join("-");
  await page.getByLabel("Chave da OpenAI").fill(key);
  await page.getByRole("button", { name: "Salvar e testar" }).click();
  await expect.poll(() => submitted).toEqual({ apiKey: key });
  await expect(page.locator("body")).not.toContainText(key);
  await expect(page.getByLabel("Chave da OpenAI")).toHaveValue("");
});

test("persiste seleção OpenAI e impede principal e fallback duplicados", async ({ page }) => {
  await mockAi(page);
  let saved: unknown;
  await page.route("**/api/settings/ai-models/selection", async (route) => {
    saved = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(saved) });
  });
  await login(page);
  await page.goto("/settings/ai");
  const primary = page.getByLabel("Modelo principal de IA");
  const fallback = page.getByLabel("Modelo fallback de IA");

  await expect(primary).toHaveValue(principal.key);
  await expect(fallback.locator(`option[value="${principal.key}"]`)).toHaveCount(0);

  await fallback.selectOption(economico.key);
  await primary.selectOption(economico.key);
  await expect(fallback).toHaveValue("");
  await expect(fallback.locator(`option[value="${economico.key}"]`)).toHaveCount(0);
  await page.getByRole("button", { name: "Usar estes modelos" }).click();
  await expect.poll(() => saved).toEqual({
    primaryModelKey: economico.key,
    fallbackModelKey: null,
    reasoningEffort: "low",
    executionBackend: "openai_byok",
  });
});

test("diagnóstico informa Gateway, modelo e base sem revelar credencial", async ({ page }) => {
  await mockAi(page);
  await page.route("**/api/settings/ai-diagnostics", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      ok: true,
      gateway: "smartzap-staging",
      model: principal.modelId,
      durationMs: 245,
      credentialFingerprint: "sha256:1234…abcd",
      source: { found: true, documentName: "fonte-conhecida.txt" },
      knowledge: {
        configured: true,
        ready: true,
        instanceId: "smartzap-knowledge-v2",
        embeddingModel: "@cf/baai/bge-m3",
        actualEmbeddingModel: "@cf/baai/bge-m3",
        status: "ready",
      },
    }),
  }));
  await login(page);
  await page.goto("/settings/ai");
  await page.getByRole("button", { name: "Testar minha IA" }).click();
  await expect(page.getByRole("status")).toContainText("Geração funcionando");
  await expect(page.getByRole("status")).toContainText("245 ms");
  await expect(page.getByRole("status")).toContainText("Base de conhecimento: pronta");
  await expect(page.getByRole("status")).toContainText("Fonte recuperada: fonte-conhecida.txt");
  await expect(page.locator("body")).not.toContainText("Bearer");
});
