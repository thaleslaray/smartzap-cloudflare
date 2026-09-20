import {
  deleteVaultJsonWhenIdle,
  hasValidVaultKey,
  readVaultJson,
  writeVaultJsonWhenIdle,
} from "../security/vault";
import type { AiModelDescriptor } from "./contract";

export type ExternalAiProvider = "openai";
export type AiBillingMode = "byok";

type StoredProviderCredential = {
  provider: ExternalAiProvider;
  apiKey: string;
  fingerprint: string;
  validatedAt: string;
};

export type ProviderCredentialStatus = {
  provider: ExternalAiProvider;
  configured: boolean;
  fingerprint: string | null;
  validatedAt: string | null;
};

const PROVIDERS: ExternalAiProvider[] = ["openai"];

function vaultName(provider: ExternalAiProvider) {
  return `ai_provider_${provider}`;
}

function rootKey(env: Env): string {
  if (!hasValidVaultKey(env.SMARTZAP_VAULT_KEY))
    throw new Error("cofre do SmartZap não está configurado");
  return env.SMARTZAP_VAULT_KEY!;
}

async function fingerprint(apiKey: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(apiKey));
  return [...new Uint8Array(hash)].slice(0, 6)
    .map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function isExternalAiProvider(value: string): value is ExternalAiProvider {
  return value === "openai";
}

export function externalProviderForModel(
  model: AiModelDescriptor,
): ExternalAiProvider | null {
  return isExternalAiProvider(model.provider) ? model.provider : null;
}

export async function getAiBillingMode(db: D1Database): Promise<AiBillingMode> {
  void db;
  return "byok";
}

export async function setAiBillingMode(db: D1Database, mode: AiBillingMode): Promise<void> {
  void db;
  if (mode !== "byok") throw new Error("o SmartZap usa exclusivamente OpenAI BYOK");
}

export async function readProviderCredential(
  env: Env,
  provider: ExternalAiProvider,
): Promise<StoredProviderCredential | null> {
  return readVaultJson<StoredProviderCredential>(env.DB, rootKey(env), vaultName(provider));
}

export async function saveProviderCredential(
  env: Env,
  provider: ExternalAiProvider,
  apiKey: string,
): Promise<ProviderCredentialStatus> {
  const normalized = apiKey.trim();
  if (normalized.length < 16 || normalized.length > 512)
    throw new Error("chave do provider inválida");
  const record: StoredProviderCredential = {
    provider,
    apiKey: normalized,
    fingerprint: await fingerprint(normalized),
    validatedAt: new Date().toISOString(),
  };
  await writeVaultJsonWhenIdle(env.DB, rootKey(env), vaultName(provider), record);
  return {
    provider,
    configured: true,
    fingerprint: record.fingerprint,
    validatedAt: record.validatedAt,
  };
}

export async function deleteProviderCredential(
  env: Env,
  provider: ExternalAiProvider,
): Promise<void> {
  rootKey(env);
  await deleteVaultJsonWhenIdle(env.DB, vaultName(provider));
}

export async function providerCredentialStatuses(env: Env): Promise<ProviderCredentialStatus[]> {
  return Promise.all(PROVIDERS.map(async (provider) => {
    const record = hasValidVaultKey(env.SMARTZAP_VAULT_KEY)
      ? await readProviderCredential(env, provider)
      : null;
    return {
      provider,
      configured: Boolean(record?.apiKey),
      fingerprint: record?.fingerprint ?? null,
      validatedAt: record?.validatedAt ?? null,
    };
  }));
}

export async function providerApiKeysForModels(
  env: Env,
  models: Array<AiModelDescriptor | null>,
): Promise<Map<ExternalAiProvider, string>> {
  const keys = new Map<ExternalAiProvider, string>();
  if (!hasValidVaultKey(env.SMARTZAP_VAULT_KEY)) return keys;
  const providers = [...new Set(models.flatMap((model) => {
    const provider = model ? externalProviderForModel(model) : null;
    return provider ? [provider] : [];
  }))];
  await Promise.all(providers.map(async (provider) => {
    const credential = await readProviderCredential(env, provider);
    if (credential?.apiKey) keys.set(provider, credential.apiKey);
  }));
  return keys;
}
