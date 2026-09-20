import type { Context, Next } from 'hono'
import { getCookie } from 'hono/cookie'
import { hashSessionToken } from '../domain/session'

const PUBLIC = new Set(['/api/health', '/api/auth/login', '/api/auth/config'])

// Comparação timing-safe canônica: digere os dois lados (SHA-256) para igualar os
// comprimentos — sem early-return que vaze o tamanho do secret — e compara com
// crypto.subtle.timingSafeEqual do runtime Workers.
export async function timingSafeEqualStr(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder()
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ])
  // Cast local: lib.dom.d.ts (carregada por padrão) sombreia o SubtleCrypto do runtime
  // Workers (worker-configuration.d.ts) e omite timingSafeEqual no tipo resultante —
  // o método existe em runtime (workerd), só falta no tipo.
  const subtle = crypto.subtle as unknown as { timingSafeEqual(a: ArrayBuffer, b: ArrayBuffer): boolean }
  return subtle.timingSafeEqual(da, db)
}

// A credencial mutável de QA é deliberadamente impossível em preview e
// produção, mesmo que um binding seja adicionado por engano nesses ambientes.
export function allowsQaMutationKey(environment: string): boolean {
  return environment === 'staging' || environment === 'test'
}

/**
 * Confere a credencial destrutiva/mutável de QA sem aceitar sessão de usuário
 * nem a API key operacional. Rotas de homologação paga usam esta segunda
 * guarda para permanecerem impossíveis em preview e produção, mesmo quando o
 * chamador já passou pelo requireAuth geral.
 */
export async function hasValidQaMutationCredential(
  c: Context<{ Bindings: Env }>,
): Promise<boolean> {
  const mutationKey = c.req.header('x-qa-mutation-key')
  return Boolean(
    mutationKey
    && allowsQaMutationKey(c.env.ENVIRONMENT)
    && c.env.QA_STAGING_MUTATION_API_KEY
    && await timingSafeEqualStr(mutationKey, c.env.QA_STAGING_MUTATION_API_KEY),
  )
}

export async function requireAuth(c: Context<{ Bindings: Env }>, next: Next) {
  const path = new URL(c.req.url).pathname
  if (PUBLIC.has(path)) return next()

  // 1) API key operacional (Bearer ou X-API-Key), comparação timing-safe.
  const key = c.req.header('x-api-key') ?? c.req.header('authorization')?.replace(/^Bearer /, '')
  if (key && c.env.SMARTZAP_API_KEY && (await timingSafeEqualStr(key, c.env.SMARTZAP_API_KEY))) return next()

  // 2) Credencial mutável exclusiva para fixtures de carga/homologação no
  // staging e no runtime de teste. Preview e produção falham fechados.
  if (await hasValidQaMutationCredential(c)) return next()

  // 3) Credencial técnica exclusiva para homologação remota. Ela nunca pode
  // autorizar mutações: mesmo que vaze, POST/PATCH/PUT/DELETE continuam 401.
  // Mantê-la separada evita rotacionar a chave operacional usada por clientes.
  const readOnlyKey = c.req.header('x-qa-readonly-key')
  if (
    readOnlyKey &&
    (c.req.method === 'GET' || c.req.method === 'HEAD') &&
    c.env.QA_READONLY_API_KEY &&
    (await timingSafeEqualStr(readOnlyKey, c.env.QA_READONLY_API_KEY))
  ) return next()

  // 4) Sessão revogável com consistência forte no D1. O token bruto nunca é persistido.
  const token = getCookie(c, 'smartzap_session')
  if (token) {
    const row = await c.env.DB.prepare(
      'SELECT 1 AS ok FROM sessions WHERE token_hash = ?1 AND expires_at > unixepoch()'
    ).bind(await hashSessionToken(token)).first<{ ok: number }>()
    if (row?.ok === 1) return next()
  }

  return c.json({ error: 'não autenticado' }, 401)
}
