import { DEFAULT_GRAPH_VERSION, sanitizeMetaDetail } from './client'
import { hasValidVaultKey, readVaultJson } from '../security/vault'

const GRAPH_ORIGIN = 'https://graph.facebook.com'
const META_TIMEOUT_MS = 15_000
export const EMBEDDED_SIGNUP_APP_VAULT_RECORD = 'meta_embedded_signup_app'

export type EmbeddedSignupAppSecrets = {
  appId: string
  configId: string
  appSecret: string
  verifyToken: string
  graphVersion: string
}

export type EmbeddedSignupPhone = {
  id: string
  displayPhoneNumber: string | null
  displayName: string | null
  platformType: string | null
  isOnBusinessApp: boolean | null
}

export type EmbeddedSignupWaba = {
  businessPortfolioId: string
}

export type EmbeddedSignupToken = {
  token: string
  tokenExpiresAt: string | null
}

export class EmbeddedSignupError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message)
    this.name = 'EmbeddedSignupError'
  }
}

function validAppSecrets(value: Partial<EmbeddedSignupAppSecrets> | null): value is EmbeddedSignupAppSecrets {
  return Boolean(
    value && /^\d{5,32}$/.test(value.appId ?? '') && /^\d{5,64}$/.test(value.configId ?? '') &&
    value.appSecret && value.verifyToken && /^v\d+\.\d+$/.test(value.graphVersion ?? ''),
  )
}

export async function getEmbeddedSignupAppSecrets(env: Env): Promise<EmbeddedSignupAppSecrets | null> {
  const keys = [env.SMARTZAP_VAULT_KEY, env.SMARTZAP_VAULT_KEY_NEXT]
    .filter((key): key is string => hasValidVaultKey(key))
  for (const key of keys) {
    try {
      const stored = await readVaultJson<Partial<EmbeddedSignupAppSecrets>>(
        env.DB, key, EMBEDDED_SIGNUP_APP_VAULT_RECORD,
      )
      if (validAppSecrets(stored)) return stored
    } catch {
      // Durante rotacao, apenas uma das chaves pode abrir o registro.
    }
  }
  const legacy: Partial<EmbeddedSignupAppSecrets> = {
    appId: env.META_APP_ID,
    configId: env.META_EMBEDDED_SIGNUP_CONFIG_ID,
    appSecret: env.META_APP_SECRET,
    verifyToken: env.META_VERIFY_TOKEN,
    graphVersion: env.META_GRAPH_VERSION || DEFAULT_GRAPH_VERSION,
  }
  return validAppSecrets(legacy) ? legacy : null
}

function graphBase(version = DEFAULT_GRAPH_VERSION): string {
  if (!/^v\d+\.\d+$/.test(version)) throw new EmbeddedSignupError('versao Graph invalida', 400)
  return `${GRAPH_ORIGIN}/${version}`
}

async function graphJson(
  url: string,
  init: RequestInit,
): Promise<Record<string, unknown>> {
  const parsed = new URL(url)
  if (parsed.origin !== GRAPH_ORIGIN) throw new EmbeddedSignupError('origem Graph invalida', 400)
  let response: Response
  try {
    response = await fetch(parsed.toString(), {
      ...init,
      signal: AbortSignal.timeout(META_TIMEOUT_MS),
    })
  } catch {
    throw new EmbeddedSignupError('Meta indisponivel ou timeout', 503)
  }
  const body = await response.json().catch(() => null) as Record<string, unknown> | null
  const error = body?.error as Record<string, unknown> | undefined
  if (!response.ok || error || !body) {
    throw new EmbeddedSignupError(
      sanitizeMetaDetail(error?.error_user_msg ?? error?.message ?? `HTTP ${response.status}`),
      response.status >= 400 && response.status < 500 ? 400 : 502,
    )
  }
  return body
}

export async function exchangeEmbeddedSignupCode(params: {
  appId: string
  appSecret: string
  code: string
  graphVersion?: string
}): Promise<EmbeddedSignupToken> {
  const url = new URL(`${graphBase(params.graphVersion)}/oauth/access_token`)
  url.searchParams.set('client_id', params.appId)
  url.searchParams.set('client_secret', params.appSecret)
  url.searchParams.set('code', params.code)
  const result = await graphJson(url.toString(), { method: 'GET' })
  if (typeof result.access_token !== 'string' || result.access_token.length < 20)
    throw new EmbeddedSignupError('Meta nao devolveu uma credencial valida')
  const expiresIn = typeof result.expires_in === 'number'
    ? result.expires_in
    : typeof result.expires_in === 'string' && /^\d+$/.test(result.expires_in)
      ? Number(result.expires_in)
      : null
  return {
    token: result.access_token,
    tokenExpiresAt: expiresIn && Number.isFinite(expiresIn) && expiresIn > 0
      ? new Date(Date.now() + expiresIn * 1_000).toISOString()
      : null,
  }
}

export async function listEmbeddedSignupPhones(params: {
  wabaId: string
  token: string
  graphVersion?: string
}): Promise<EmbeddedSignupPhone[]> {
  const url = new URL(`${graphBase(params.graphVersion)}/${params.wabaId}/phone_numbers`)
  url.searchParams.set('limit', '100')
  url.searchParams.set(
    'fields',
    'id,display_phone_number,verified_name,platform_type,is_on_biz_app',
  )
  const result = await graphJson(url.toString(), {
    method: 'GET',
    headers: { authorization: `Bearer ${params.token}` },
  })
  if (!Array.isArray(result.data)) throw new EmbeddedSignupError('Meta devolveu uma lista de numeros invalida')
  return result.data.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const value = item as Record<string, unknown>
    if (typeof value.id !== 'string' || !/^\d{5,32}$/.test(value.id)) return []
    return [{
      id: value.id,
      displayPhoneNumber: typeof value.display_phone_number === 'string' ? value.display_phone_number : null,
      displayName: typeof value.verified_name === 'string' ? value.verified_name : null,
      platformType: typeof value.platform_type === 'string' ? value.platform_type : null,
      isOnBusinessApp: typeof value.is_on_biz_app === 'boolean' ? value.is_on_biz_app : null,
    }]
  })
}

export async function getEmbeddedSignupWaba(params: {
  wabaId: string
  token: string
  graphVersion?: string
}): Promise<EmbeddedSignupWaba> {
  const url = new URL(`${graphBase(params.graphVersion)}/${params.wabaId}`)
  url.searchParams.set('fields', 'owner_business_info')
  const result = await graphJson(url.toString(), {
    method: 'GET',
    headers: { authorization: `Bearer ${params.token}` },
  })
  const owner = result.owner_business_info
  const businessPortfolioId = owner && typeof owner === 'object'
    ? (owner as Record<string, unknown>).id
    : null
  if (typeof businessPortfolioId !== 'string' || !/^\d{5,32}$/.test(businessPortfolioId))
    throw new EmbeddedSignupError('Meta nao devolveu o portfolio empresarial da WABA')
  return { businessPortfolioId }
}

export async function requestCoexistenceSync(params: {
  phoneNumberId: string
  token: string
  syncType: 'history' | 'smb_app_state_sync'
  graphVersion?: string
}): Promise<void> {
  await graphJson(`${graphBase(params.graphVersion)}/${params.phoneNumberId}/smb_app_data`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${params.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ messaging_product: 'whatsapp', sync_type: params.syncType }),
  })
}
