import { settingsDb } from '../db/settings'
import { whatsappChannelsDb, type WhatsAppConnectionMode } from '../db/whatsapp-channels'
import { META_VAULT_RECORD, readVaultJson } from '../security/vault'

import { DEFAULT_GRAPH_VERSION } from './client'

export type MetaSecrets = {
  token: string
  appId: string
  appSecret: string
  verifyToken: string
  callbackUrl: string
  graphVersion: string
  tokenExpiresAt?: string | null
}

export type Credentials = {
  token: string; phoneId: string; wabaId: string; appId: string
  appSecret: string; verifyToken?: string; callbackUrl: string; graphVersion: string
  channelId?: string; accountId?: string; connectionMode?: WhatsAppConnectionMode
}

function validMetaSecrets(value: Partial<MetaSecrets> | null): value is MetaSecrets {
  if (!value?.token || !value.appSecret || !value.verifyToken) return false
  if (!/^\d{5,32}$/.test(value.appId ?? '')) return false
  if (!/^v\d+\.\d+$/.test(value.graphVersion ?? '')) return false
  try {
    if (new URL(value.callbackUrl ?? '').protocol !== 'https:') return false
    return value.tokenExpiresAt == null || Number.isFinite(Date.parse(value.tokenExpiresAt))
  } catch {
    return false
  }
}

function tokenIsUsable(meta: MetaSecrets): boolean {
  return !meta.tokenExpiresAt || Date.parse(meta.tokenExpiresAt) > Date.now()
}

export async function getMetaSecrets(
  env: Env,
  vaultRecord = META_VAULT_RECORD,
): Promise<MetaSecrets | null> {
  const candidateKeys = [env.SMARTZAP_VAULT_KEY, env.SMARTZAP_VAULT_KEY_NEXT]
    .filter((key): key is string => Boolean(key))
  for (const key of candidateKeys) {
    try {
      const stored = await readVaultJson<Partial<MetaSecrets>>(env.DB, key, vaultRecord)
      if (validMetaSecrets(stored)) return stored
    } catch {
      // Durante a janela de rotação, uma das duas chaves necessariamente falhará.
    }
  }
  // Bindings legados pertencem somente ao registro padrão. Um canal novo com
  // registro próprio ausente nunca pode herdar silenciosamente outro token.
  if (vaultRecord !== META_VAULT_RECORD) return null
  const legacy: Partial<MetaSecrets> = {
    token: env.WHATSAPP_TOKEN,
    appId: env.META_APP_ID,
    appSecret: env.META_APP_SECRET,
    verifyToken: env.META_VERIFY_TOKEN,
    callbackUrl: env.META_EXPECTED_CALLBACK_URL,
    graphVersion: env.META_GRAPH_VERSION || DEFAULT_GRAPH_VERSION,
  }
  if (validMetaSecrets(legacy)) return legacy
  return null
}

export type WebhookMetaCandidate = {
  meta: MetaSecrets
  wabaIds: string[]
  acceptsAnyWaba: boolean
}

export async function getWebhookMetaCandidates(env: Env): Promise<WebhookMetaCandidate[]> {
  const channels = await whatsappChannelsDb(env.DB).list()
  const recordWabas = new Map<string, Set<string>>([[META_VAULT_RECORD, new Set()]])
  for (const channel of channels) {
    const wabas = recordWabas.get(channel.credentialVaultName) ?? new Set<string>()
    wabas.add(channel.wabaId)
    recordWabas.set(channel.credentialVaultName, wabas)
  }
  if (env.META_EXPECTED_WABA_ID?.trim())
    recordWabas.get(META_VAULT_RECORD)!.add(env.META_EXPECTED_WABA_ID.trim())

  const configured = await Promise.all([...recordWabas].map(async ([recordName, wabaIds]) => ({
    meta: await getMetaSecrets(env, recordName).catch(() => null),
    wabaIds,
  })))
  const unique = new Map<string, WebhookMetaCandidate>()
  for (const candidate of configured) {
    if (!candidate.meta) continue
    const key = `${candidate.meta.appId}:${candidate.meta.appSecret}:${candidate.meta.verifyToken}`
    const current = unique.get(key)
    const wabaIds = new Set([...(current?.wabaIds ?? []), ...candidate.wabaIds])
    unique.set(key, {
      meta: candidate.meta,
      wabaIds: [...wabaIds],
      acceptsAnyWaba: channels.length === 0,
    })
  }
  return [...unique.values()]
}

export async function getCredentials(env: Env): Promise<Credentials | null> {
  const channels = whatsappChannelsDb(env.DB)
  const channel = await channels.getDefault()
  // Depois que a instalação materializa canais, o estado operacional deles é
  // soberano. Um padrão pausado/desconectado não pode ressuscitar pelo par
  // legado mantido apenas para compatibilidade de rollback.
  if (!channel && await channels.hasAny()) return null
  const legacy = settingsDb(env.DB)
  const [phoneId, wabaId] = channel
    ? [channel.phoneNumberId, channel.wabaId]
    : await Promise.all([
      legacy.get('whatsapp_phone_id'),
      legacy.get('whatsapp_waba_id'),
    ])
  if (!phoneId) return null
  const meta = await getMetaSecrets(env, channel?.credentialVaultName)
  if (!meta || !tokenIsUsable(meta)) return null
  if (!phoneId) return null
  if (!['development', 'test'].includes(env.ENVIRONMENT)) {
    const expectedPhone = env.META_EXPECTED_PHONE_ID?.trim()
    const expectedWaba = env.META_EXPECTED_WABA_ID?.trim()
    if (expectedPhone && phoneId !== expectedPhone) return null
    if (expectedWaba && wabaId !== expectedWaba)
      return null
  }
  return {
    token: meta.token,
    phoneId,
    wabaId: wabaId ?? '',
    appId: meta.appId,
    appSecret: meta.appSecret,
    verifyToken: meta.verifyToken,
    callbackUrl: meta.callbackUrl,
    graphVersion: meta.graphVersion,
    channelId: channel?.id ?? 'legacy_default',
    accountId: channel?.accountId ?? 'legacy_account',
    connectionMode: channel?.connectionMode ?? 'cloud_api_exclusive',
  }
}

async function credentialsForChannel(
  env: Env,
  channel: NonNullable<Awaited<ReturnType<ReturnType<typeof whatsappChannelsDb>['getById']>>>,
): Promise<Credentials | null> {
  const meta = await getMetaSecrets(env, channel.credentialVaultName)
  if (!meta || !tokenIsUsable(meta)) return null
  return {
    token: meta.token,
    phoneId: channel.phoneNumberId,
    wabaId: channel.wabaId,
    appId: meta.appId,
    appSecret: meta.appSecret,
    verifyToken: meta.verifyToken,
    callbackUrl: meta.callbackUrl,
    graphVersion: meta.graphVersion,
    channelId: channel.id,
    accountId: channel.accountId,
    connectionMode: channel.connectionMode,
  }
}

export async function getCredentialsForPhoneNumber(
  env: Env,
  phoneNumberId: string,
  expectedWabaId?: string,
): Promise<Credentials | null> {
  const channels = whatsappChannelsDb(env.DB)
  await channels.getDefault()
  const channel = await channels.getByPhoneNumberId(phoneNumberId)
  if (!channel || channel.status !== 'active') return null
  if (expectedWabaId && channel.wabaId !== expectedWabaId) return null
  return credentialsForChannel(env, channel)
}

export async function getCredentialsForWaba(
  env: Env,
  wabaId: string,
): Promise<Credentials | null> {
  const channels = whatsappChannelsDb(env.DB)
  await channels.getDefault()
  const channel = await channels.getByWabaId(wabaId)
  return channel ? credentialsForChannel(env, channel) : null
}

export async function getCredentialsForChannelId(
  env: Env,
  channelId: string,
): Promise<Credentials | null> {
  const channel = await whatsappChannelsDb(env.DB).getById(channelId)
  return channel?.status === 'active' ? credentialsForChannel(env, channel) : null
}
