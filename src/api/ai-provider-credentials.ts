import { Hono } from "hono";
import { z } from "zod";
import { aiModelsDb } from "../db/ai-models";
import { probeAvailableAiModel } from "../ai/selected-binding";
import {
  deleteProviderCredential,
  isExternalAiProvider,
  providerCredentialStatuses,
  readProviderCredential,
  saveProviderCredential,
  type ExternalAiProvider,
} from "../ai/provider-credentials";
import { readJsonBody } from "./body";

const CredentialSchema = z.object({ apiKey: z.string().trim().min(16).max(512) }).strict();

function providerParam(value: string): ExternalAiProvider | null {
  return isExternalAiProvider(value) ? value : null;
}

async function modelForProvider(env: Env, provider: ExternalAiProvider) {
  return (await aiModelsDb(env.DB).list(true)).find(
    (model) => model.provider === provider && model.status !== "unavailable",
  ) ?? null;
}

function safeCredentialError(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  // Só mensagens internas, enumeradas e sem material do provider podem chegar
  // ao cliente. Corpos, headers e mensagens lançadas por SDKs externos nunca
  // são refletidos, mesmo que mencionem "provider" ou "modelo".
  if (message === "cofre do SmartZap não está configurado") return message;
  if (message === "não foi possível abrir o cofre; confira a chave de recuperação")
    return message;
  if (message === "o cofre está em rotação; finalize a troca antes de salvar credenciais")
    return message;
  return "a chave não foi aceita pelo provider; confira a credencial e tente novamente";
}

export const aiProviderCredentialRoutes = new Hono<{ Bindings: Env }>()
  .get("/", async (c) => c.json({
    mode: "byok" as const,
    providers: await providerCredentialStatuses(c.env),
  }))
  .put("/mode", async (c) => {
    void c;
    return c.json({
      error: "o SmartZap usa exclusivamente sua chave OpenAI; não há modo de cobrança para alternar",
    }, 410);
  })
  .post("/:provider/credentials", async (c) => {
    const provider = providerParam(c.req.param("provider"));
    if (!provider) return c.json({ error: "provider inválido" }, 404);
    const raw = await readJsonBody(c, 2_048);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const parsed = CredentialSchema.safeParse(raw.value);
    if (!parsed.success) return c.json({ error: "chave do provider inválida" }, 400);
    const model = await modelForProvider(c.env, provider);
    if (!model) return c.json({ error: "não existe modelo homologado para esse provider" }, 409);
    try {
      const result = await probeAvailableAiModel(c.env, model.key, parsed.data.apiKey);
      if (result.status !== "success")
        return c.json({
          error: "a chave não foi aceita pelo provider; confira a credencial e tente novamente",
        }, 422);
      return c.json(await saveProviderCredential(c.env, provider, parsed.data.apiKey));
    } catch (error) {
      return c.json({ error: safeCredentialError(error) }, 422);
    }
  })
  .post("/:provider/test", async (c) => {
    const provider = providerParam(c.req.param("provider"));
    if (!provider) return c.json({ error: "provider inválido" }, 404);
    try {
      const [credential, model] = await Promise.all([
        readProviderCredential(c.env, provider),
        modelForProvider(c.env, provider),
      ]);
      if (!credential || !model) return c.json({ error: "chave não configurada" }, 409);
      const result = await probeAvailableAiModel(c.env, model.key, credential.apiKey);
      if (result.status !== "success")
        return c.json({ error: "o provider não respondeu corretamente" }, 422);
      return c.json({ ok: true, provider, modelKey: model.key, durationMs: result.durationMs });
    } catch (error) {
      return c.json({ error: safeCredentialError(error) }, 422);
    }
  })
  .delete("/:provider/credentials", async (c) => {
    const provider = providerParam(c.req.param("provider"));
    if (!provider) return c.json({ error: "provider inválido" }, 404);
    await deleteProviderCredential(c.env, provider);
    return c.json({ ok: true });
  });
