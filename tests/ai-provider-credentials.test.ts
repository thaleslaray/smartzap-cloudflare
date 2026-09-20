import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteProviderCredential,
  getAiBillingMode,
  providerApiKeysForModels,
  providerCredentialStatuses,
  saveProviderCredential,
  setAiBillingMode,
} from "../src/ai/provider-credentials";
import { readVaultJson } from "../src/security/vault";
import type { AiModelDescriptor } from "../src/ai/contract";
import { createApp } from "../src/api/router";

const VAULT_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY";
const openAiModel = {
  key: "openai:openai/gpt-test",
  provider: "openai",
  modelId: "openai/gpt-test",
} as AiModelDescriptor;

describe("credenciais BYOK", () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM secret_vault WHERE name LIKE 'ai_provider_%'").run();
    await env.DB.prepare("DELETE FROM settings WHERE key='ai_billing_mode'").run();
    await env.DB.prepare("DELETE FROM knowledge_documents WHERE id='diagnostics-known-source'").run();
    await env.DB.prepare(
      "UPDATE ai_model_selection SET execution_backend='openai_byok' WHERE scope='global'",
    ).run();
  });

  afterEach(() => vi.unstubAllGlobals());

  it("usa BYOK como modo único e disponibiliza somente a chave OpenAI", async () => {
    const testEnv = { ...env, SMARTZAP_VAULT_KEY: VAULT_KEY } as unknown as Env;
    expect(await getAiBillingMode(env.DB)).toBe("byok");
    await saveProviderCredential(testEnv, "openai", "fixture-openai-provider-key-1234567890");
    await setAiBillingMode(env.DB, "byok");
    expect(await providerApiKeysForModels(testEnv, [openAiModel])).toEqual(
      new Map([["openai", "fixture-openai-provider-key-1234567890"]]),
    );
  });

  it("armazena cifrado, retorna só fingerprint e remove sem resíduo", async () => {
    const testEnv = { ...env, SMARTZAP_VAULT_KEY: VAULT_KEY } as unknown as Env;
    const secret = "fixture-openai-provider-key-1234567890";
    const status = await saveProviderCredential(testEnv, "openai", secret);
    expect(status).toMatchObject({ configured: true, provider: "openai" });
    expect(status.fingerprint).not.toContain("fixture-openai");
    const row = await env.DB.prepare(
      "SELECT ciphertext FROM secret_vault WHERE name='ai_provider_openai'",
    ).first<{ ciphertext: string }>();
    expect(row?.ciphertext).not.toContain(secret);
    const statuses = await providerCredentialStatuses(testEnv);
    expect(statuses.find((item) => item.provider === "openai")).toEqual(status);
    await deleteProviderCredential(testEnv, "openai");
    expect(await readVaultJson(env.DB, VAULT_KEY, "ai_provider_openai")).toBeNull();
  });

  it("falha fechada quando a chave raiz do cofre não existe", async () => {
    const testEnv = { ...env, SMARTZAP_VAULT_KEY: undefined } as unknown as Env;
    const fixtureKey = ["sk", "test", "12345678901234567890"].join("-");
    await expect(saveProviderCredential(testEnv, "openai", fixtureKey))
      .rejects.toThrow("cofre do SmartZap não está configurado");
    expect((await providerCredentialStatuses(testEnv)).every((item) => !item.configured)).toBe(true);
  });

  it("protege a API, valida candidato e nunca devolve a chave", async () => {
    const app = createApp();
    const testEnv = {
      ...env,
      SMARTZAP_VAULT_KEY: VAULT_KEY,
      SMARTZAP_API_KEY: "dev-api-key",
      CLOUDFLARE_ACCOUNT_ID: "account-id",
      AI_GATEWAY_API_TOKEN: "gateway-token",
      AI_GATEWAY_ID: "smartzap-test",
      AI_PROVIDER_TIMEOUT_MS: "1000",
    } as unknown as Env;
    expect((await app.request("https://smartzap.test/api/settings/ai-providers", {}, testEnv)).status)
      .toBe(401);

    const providerKey = "fixture-openai-provider-key-1234567890";
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(init?.body)).not.toContain(providerKey);
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${providerKey}`);
      return new Response(JSON.stringify({ output_text: "OK", status: "completed" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetcher);
    const saved = await app.request(
      "https://smartzap.test/api/settings/ai-providers/openai/credentials",
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "dev-api-key" },
        body: JSON.stringify({ apiKey: providerKey }),
      },
      testEnv,
    );
    const payload = await saved.json();
    expect(saved.status, JSON.stringify(payload)).toBe(200);
    const body = JSON.stringify(payload);
    expect(body).not.toContain(providerKey);
    expect(body).toContain('"configured":true');
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("não reflete corpo nem credencial quando o provider rejeita a chave", async () => {
    const app = createApp();
    const testEnv = {
      ...env,
      SMARTZAP_VAULT_KEY: VAULT_KEY,
      SMARTZAP_API_KEY: "dev-api-key",
      CLOUDFLARE_ACCOUNT_ID: "account-id",
      AI_GATEWAY_API_TOKEN: "gateway-token",
      AI_GATEWAY_ID: "smartzap-test",
      AI_PROVIDER_TIMEOUT_MS: "1000",
    } as unknown as Env;
    const providerKey = "fixture-rejected-provider-key-1234567890";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      error: `provider rejected model; leaked input was ${providerKey}`,
    }), {
      status: 401,
      headers: { "content-type": "application/json" },
    })));

    const response = await app.request(
      "https://smartzap.test/api/settings/ai-providers/openai/credentials",
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "dev-api-key" },
        body: JSON.stringify({ apiKey: providerKey }),
      },
      testEnv,
    );
    const body = await response.text();
    expect(response.status).toBe(422);
    expect(body).toBe(JSON.stringify({
      error: "a chave não foi aceita pelo provider; confira a credencial e tente novamente",
    }));
    expect(body).not.toContain(providerKey);
    expect(await readVaultJson(env.DB, VAULT_KEY, "ai_provider_openai")).toBeNull();
  });

  it("preserva a chave OpenAI anterior quando a rotação é rejeitada", async () => {
    const app = createApp();
    const testEnv = {
      ...env,
      SMARTZAP_VAULT_KEY: VAULT_KEY,
      SMARTZAP_API_KEY: "dev-api-key",
      CLOUDFLARE_ACCOUNT_ID: "account-id",
      AI_GATEWAY_API_TOKEN: "gateway-token",
      AI_GATEWAY_ID: "smartzap-test",
      AI_PROVIDER_TIMEOUT_MS: "1000",
    } as unknown as Env;
    const previousKey = "fixture-previous-openai-key-1234567890";
    const rejectedKey = "fixture-rejected-openai-key-1234567890";
    await saveProviderCredential(testEnv, "openai", previousKey);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      error: "invalid_api_key",
    }), {
      status: 401,
      headers: { "content-type": "application/json" },
    })));

    const response = await app.request(
      "https://smartzap.test/api/settings/ai-providers/openai/credentials",
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "dev-api-key" },
        body: JSON.stringify({ apiKey: rejectedKey }),
      },
      testEnv,
    );

    expect(response.status).toBe(422);
    const stored = await readVaultJson<{ apiKey: string }>(
      env.DB,
      VAULT_KEY,
      "ai_provider_openai",
    );
    expect(stored?.apiKey).toBe(previousKey);
    expect(JSON.stringify(await response.json())).not.toContain(rejectedKey);
  });

  it("executa o diagnóstico integrado sem devolver a chave", async () => {
    const providerKey = "fixture-openai-diagnostics-key-1234567890";
    const sourceText = "Fonte conhecida recuperada.";
    const aiSearch = {
      create: vi.fn(async () => ({
        items: { upload: async () => ({ id: "x" }), delete: async () => {} },
        search: vi.fn(async (input: { messages: Array<{ content: string }> }) => {
          expect(input.messages[0].content).toBe(sourceText);
          return { data: [{ text: sourceText }] };
        }),
        info: async () => ({
          id: "smartzap-knowledge-v2",
          status: "ready",
          embedding_model: "@cf/baai/bge-m3",
        }),
      })),
      get: vi.fn(),
    };
    const testEnv = {
      ...env,
      SMARTZAP_VAULT_KEY: VAULT_KEY,
      SMARTZAP_API_KEY: "dev-api-key",
      CLOUDFLARE_ACCOUNT_ID: "account-id",
      AI_GATEWAY_API_TOKEN: "gateway-token",
      AI_GATEWAY_ID: "smartzap-test",
      AI_PROVIDER_TIMEOUT_MS: "1000",
      AI_SEARCH: aiSearch,
    } as unknown as Env;
    await env.DB.prepare(
      `INSERT INTO knowledge_documents
       (id,name,mime_type,r2_key,checksum,status,ai_search_instance_id,ai_search_embedding_model)
       VALUES ('diagnostics-known-source','fonte-conhecida.txt','text/plain',
       'knowledge/diagnostics-known-source/fonte-conhecida.txt',?1,'ready',
       'smartzap-knowledge-v2','@cf/baai/bge-m3')`,
    ).bind("d".repeat(64)).run();
    await env.MEDIA.put("knowledge/diagnostics-known-source/fonte-conhecida.txt", sourceText);
    await saveProviderCredential(testEnv, "openai", providerKey);
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${providerKey}`);
      return new Response(JSON.stringify({ output_text: "OK", status: "completed" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetcher);

    const response = await createApp().request(
      "https://smartzap.test/api/settings/ai-diagnostics",
      { method: "POST", headers: { "x-api-key": "dev-api-key" } },
      testEnv,
    );
    const payload = await response.json() as Record<string, unknown>;
    expect(response.status, JSON.stringify(payload)).toBe(200);
    expect(payload).toMatchObject({
      ok: true,
      gateway: "smartzap-test",
      transport: "openai_byok",
      knowledge: {
        configured: true,
        ready: true,
        embeddingModel: "@cf/baai/bge-m3",
      },
      source: { found: true, documentName: "fonte-conhecida.txt" },
    });
    expect(JSON.stringify(payload)).not.toContain(providerKey);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("executa o diagnóstico pelo Codex Hub sem exigir chave OpenAI", async () => {
    const sourceText = "Fonte conhecida recuperada pelo Hub.";
    const aiSearch = {
      create: vi.fn(async () => ({
        items: { upload: async () => ({ id: "x" }), delete: async () => {} },
        search: vi.fn(async () => ({ data: [{ text: sourceText }] })),
        info: async () => ({
          id: "smartzap-knowledge-v2",
          status: "ready",
          embedding_model: "@cf/baai/bge-m3",
        }),
      })),
      get: vi.fn(),
    };
    const hubFetch = vi.fn(async (request: Request) => Response.json({
      ok: true,
      data: {
        text: "FONTE_OK",
        model: "gpt-5.6-terra",
        reasoningEffort: "low",
      },
    }));
    const testEnv = {
      ...env,
      SMARTZAP_VAULT_KEY: VAULT_KEY,
      SMARTZAP_API_KEY: "dev-api-key",
      AI_PROVIDER_TIMEOUT_MS: "1000",
      AI_SEARCH: aiSearch,
      EA_CODEX_HUB: { fetch: hubFetch },
      EA_CODEX_CONSUMER_ID: `consumer_${"a".repeat(32)}`,
      EA_CODEX_CONSUMER_TOKEN: "t".repeat(43),
      EA_CODEX_INSTALLATION_ID: "smartzap-installation",
      EA_CODEX_WORKER_NAME: "smartzap-installation",
    } as unknown as Env;
    await env.DB.prepare(
      `INSERT INTO knowledge_documents
       (id,name,mime_type,r2_key,checksum,status,ai_search_instance_id,ai_search_embedding_model)
       VALUES ('diagnostics-known-source','fonte-hub.txt','text/plain',
       'knowledge/diagnostics-known-source/fonte-hub.txt',?1,'ready',
       'smartzap-knowledge-v2','@cf/baai/bge-m3')`,
    ).bind("e".repeat(64)).run();
    await env.MEDIA.put("knowledge/diagnostics-known-source/fonte-hub.txt", sourceText);
    await env.DB.prepare(
      "UPDATE ai_model_selection SET execution_backend='codex_hub' WHERE scope='global'",
    ).run();
    try {
      const response = await createApp().request(
        "https://smartzap.test/api/settings/ai-diagnostics",
        { method: "POST", headers: { "x-api-key": "dev-api-key" } },
        testEnv,
      );
      const payload = await response.json() as Record<string, unknown>;
      expect(response.status, JSON.stringify(payload)).toBe(200);
      expect(payload).toMatchObject({
        ok: true,
        gateway: "ea-codex-hub",
        transport: "codex_hub",
        credentialFingerprint: null,
        source: { found: true, documentName: "fonte-hub.txt" },
      });
      expect(hubFetch).toHaveBeenCalledOnce();
      const request = hubFetch.mock.calls[0]![0];
      expect(request.url).toBe("https://ea-codex-hub.internal/v1/generate");
      await expect(request.clone().json()).resolves.toMatchObject({ timeoutMs: 60_000 });
    } finally {
      await env.DB.prepare(
        "UPDATE ai_model_selection SET execution_backend='openai_byok' WHERE scope='global'",
      ).run();
    }
  });
});
