import { settingsDb } from "../db/settings";

export const QA_AI_FAULT_SETTING = "qa_ai_fault_v1";

export type QaAiFaultKind =
  | "openai_invalid_key"
  | "openai_quota_exhausted"
  | "openai_rate_limited"
  | "openai_timeout"
  | "openai_provider_unavailable"
  | "ai_search_unavailable";

export type QaAiFault = {
  kind: QaAiFaultKind;
  createdAt: string;
  expiresAt: string;
};

const ALLOWED = new Set<QaAiFaultKind>([
  "openai_invalid_key",
  "openai_quota_exhausted",
  "openai_rate_limited",
  "openai_timeout",
  "openai_provider_unavailable",
  "ai_search_unavailable",
]);

export function allowsQaAiFault(environment: string): boolean {
  return environment === "staging" || environment === "test";
}

export async function activeQaAiFault(env: Env): Promise<QaAiFault | null> {
  if (!allowsQaAiFault(env.ENVIRONMENT)) return null;
  const raw = await settingsDb(env.DB).get(QA_AI_FAULT_SETTING);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<QaAiFault>;
    if (
      typeof value.kind !== "string"
      || !ALLOWED.has(value.kind as QaAiFaultKind)
      || typeof value.createdAt !== "string"
      || typeof value.expiresAt !== "string"
    ) {
      await settingsDb(env.DB).delete(QA_AI_FAULT_SETTING);
      return null;
    }
    if (!Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= Date.now()) {
      await settingsDb(env.DB).delete(QA_AI_FAULT_SETTING);
      return null;
    }
    return value as QaAiFault;
  } catch {
    await settingsDb(env.DB).delete(QA_AI_FAULT_SETTING);
    return null;
  }
}

export async function setQaAiFault(
  env: Env,
  kind: QaAiFaultKind,
  ttlSeconds: number,
): Promise<QaAiFault> {
  if (!allowsQaAiFault(env.ENVIRONMENT)) throw new Error("QA indisponível");
  if (!ALLOWED.has(kind)) throw new Error("falha de QA inválida");
  const ttl = Math.max(30, Math.min(900, Math.round(ttlSeconds)));
  const now = new Date();
  const fault: QaAiFault = {
    kind,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + ttl * 1_000).toISOString(),
  };
  await settingsDb(env.DB).set(QA_AI_FAULT_SETTING, JSON.stringify(fault));
  return fault;
}

export async function clearQaAiFault(env: Env): Promise<void> {
  if (!allowsQaAiFault(env.ENVIRONMENT)) throw new Error("QA indisponível");
  await settingsDb(env.DB).delete(QA_AI_FAULT_SETTING);
}
