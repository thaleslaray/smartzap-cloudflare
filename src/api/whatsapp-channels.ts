import { Hono } from 'hono'
import { z } from 'zod'
import { readJsonBody } from './body'
import { whatsappChannelsDb, type WhatsAppChannel } from '../db/whatsapp-channels'
import { getCredentialsForChannelId, getMetaSecrets, type MetaSecrets } from '../whatsapp/credentials'
import { probeMeta } from '../whatsapp/health'
import {
  EmbeddedSignupError,
  EMBEDDED_SIGNUP_APP_VAULT_RECORD,
  exchangeEmbeddedSignupCode,
  type EmbeddedSignupAppSecrets,
  getEmbeddedSignupWaba,
  getEmbeddedSignupAppSecrets,
  listEmbeddedSignupPhones,
  requestCoexistenceSync,
} from '../whatsapp/embedded-signup'
import {
  configureMetaAppWebhookSubscription,
  configureMetaPhoneWebhookOverride,
  configureMetaWabaWebhookOverride,
} from '../whatsapp/flows'
import {
  deleteVaultJsonWhenIdle,
  hasValidVaultKey,
  writeVaultJsonWhenIdle,
} from '../security/vault'

const MetaId = z.string().trim().regex(/^\d{5,32}$/)
const NullableLabel = z.string().trim().max(120).nullable()
const BillingTimezone = z.string().trim().max(64).refine((value) => {
  try { new Intl.DateTimeFormat('en', { timeZone: value }).format(); return true } catch { return false }
}, 'fuso invalido')
const CredentialsSchema = z.object({
  token: z.string().trim().min(20).max(4096),
  appId: MetaId,
  appSecret: z.string().trim().min(8).max(512),
  verifyToken: z.string().trim().min(8).max(512),
  graphVersion: z.string().trim().regex(/^v\d+\.\d+$/),
}).strict()
const CreateSchema = z.object({
  wabaId: MetaId,
  phoneNumberId: MetaId,
  displayPhoneNumber: NullableLabel.optional(),
  displayName: NullableLabel.optional(),
  connectionMode: z.literal('cloud_api_exclusive'),
  isDefault: z.boolean().optional(),
  billingTimezone: BillingTimezone.nullable().optional(),
  credentials: CredentialsSchema.optional(),
}).strict()
const UpdateSchema = z.object({
  displayPhoneNumber: NullableLabel.optional(),
  displayName: NullableLabel.optional(),
  status: z.enum(['active', 'paused', 'disconnected']).optional(),
  isDefault: z.boolean().optional(),
  billingTimezone: BillingTimezone.nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'alteração vazia')
const RenewManualTokenSchema = z.object({
  token: z.string().trim().min(20).max(4096),
  appId: MetaId.optional(),
  appSecret: z.string().trim().min(8).max(512).optional(),
}).strict().refine(
  (value) => Boolean(value.appId) === Boolean(value.appSecret),
  'App ID e App Secret devem ser informados juntos',
)
const EmbeddedCompleteSchema = z.object({
  code: z.string().trim().min(20).max(4096),
  wabaId: MetaId,
  phoneNumberId: MetaId.optional(),
  reconnectChannelId: z.string().trim().regex(/^[A-Za-z0-9_-]{3,128}$/).optional(),
  connectionMode: z.enum(['cloud_api_exclusive', 'coexistence']),
}).strict()
const EmbeddedAppConfigSchema = z.object({
  appId: MetaId,
  configId: z.string().trim().regex(/^\d{5,64}$/),
  appSecret: z.string().trim().min(8).max(512),
  verifyToken: z.string().trim().min(1).max(512),
  graphVersion: z.string().trim().regex(/^v\d+\.\d+$/),
}).strict().or(z.object({
  appId: MetaId,
  configId: z.string().trim().regex(/^\d{5,64}$/),
  graphVersion: z.string().trim().regex(/^v\d+\.\d+$/),
  reuseExistingCredentials: z.literal(true),
}).strict())

function vaultName(phoneNumberId: string): string {
  return `meta_phone_${phoneNumberId}`
}

function publicChannel(channel: WhatsAppChannel) {
  const {
    credentialVaultName: _credentialVaultName,
    accountId: _accountId,
    ...safe
  } = channel
  return safe
}

function publicProbe(result: Awaited<ReturnType<typeof probeMeta>>) {
  return {
    ok: result.ok,
    verificationStatus: result.verificationStatus,
    retryable: result.retryable,
    error: result.error,
    code: result.code,
    httpStatus: result.httpStatus,
    fbtraceId: result.fbtraceId,
    health: result.health && {
      phoneStatus: result.health.phoneStatus,
      qualityRating: result.health.qualityRating,
      messagingLimit: result.health.messagingLimit,
      throughputLevel: result.health.throughputLevel,
      throughputMps: result.health.throughputMps,
      platformType: result.health.platformType,
      accountMode: result.health.accountMode,
      webhookSubscribed: result.health.webhookSubscribed,
      callbackMatches: result.health.effectiveWebhookCallbackMatches,
    },
  }
}

export const whatsappChannelsRoutes = new Hono<{ Bindings: Env }>()
  .get('/embedded-signup/config', async (c) => {
    const config = await getEmbeddedSignupAppSecrets(c.env)
    const enabled = Boolean(config && hasValidVaultKey(c.env.SMARTZAP_VAULT_KEY))
    return c.json({
      enabled,
      ...(enabled && config ? {
        appId: config.appId, configId: config.configId, graphVersion: config.graphVersion,
      } : {}),
      reason: enabled ? null : 'cadastre o aplicativo Meta desta instalacao',
    })
  })
  .put('/embedded-signup/config', async (c) => {
    if (!hasValidVaultKey(c.env.SMARTZAP_VAULT_KEY))
      return c.json({ error: 'cofre de credenciais indisponivel' }, 503)
    const body = await readJsonBody(c, 4_096)
    if (!body.ok) return c.json({ error: body.error }, body.status)
    const parsed = EmbeddedAppConfigSchema.safeParse(body.value)
    if (!parsed.success) return c.json({ error: 'configuracao do aplicativo Meta invalida' }, 400)
    let secrets: EmbeddedSignupAppSecrets
    if ('reuseExistingCredentials' in parsed.data) {
      const existing = await getMetaSecrets(c.env)
      if (!existing || existing.appId !== parsed.data.appId)
        return c.json({ error: 'as credenciais atuais nao pertencem a este App ID' }, 409)
      secrets = {
        appId: parsed.data.appId,
        configId: parsed.data.configId,
        appSecret: existing.appSecret,
        verifyToken: existing.verifyToken,
        graphVersion: parsed.data.graphVersion,
      }
    } else {
      secrets = parsed.data
    }
    await writeVaultJsonWhenIdle(
      c.env.DB, c.env.SMARTZAP_VAULT_KEY!, EMBEDDED_SIGNUP_APP_VAULT_RECORD, secrets,
    )
    return c.json({
      enabled: true,
      appId: secrets.appId,
      configId: secrets.configId,
      graphVersion: secrets.graphVersion,
      reason: null,
    })
  })
  .post('/embedded-signup/complete', async (c) => {
    const body = await readJsonBody(c, 8_192)
    if (!body.ok) return c.json({ error: body.error }, body.status)
    const parsed = EmbeddedCompleteSchema.safeParse(body.value)
    if (!parsed.success) return c.json({ error: 'retorno do Embedded Signup invalido' }, 400)
    const appConfig = await getEmbeddedSignupAppSecrets(c.env)
    if (!appConfig || !hasValidVaultKey(c.env.SMARTZAP_VAULT_KEY))
      return c.json({ error: 'Embedded Signup nao configurado nesta instalacao' }, 503)
    const { appId, appSecret, verifyToken, graphVersion } = appConfig

    const callbackUrl = `${new URL(c.req.url).origin}/webhook`
    let createdVault = false
    let recordName = ''
    try {
      const db = whatsappChannelsDb(c.env.DB)
      const reconnectChannel = parsed.data.reconnectChannelId
        ? await db.getById(parsed.data.reconnectChannelId)
        : null
      if (parsed.data.reconnectChannelId && !reconnectChannel)
        return c.json({ error: 'canal de reconexao nao encontrado' }, 404)
      if (reconnectChannel?.status === 'offboarded')
        return c.json({ error: 'canal autorizado nao pode ser reativado' }, 409)
      if (reconnectChannel && (
        reconnectChannel.wabaId !== parsed.data.wabaId ||
        parsed.data.phoneNumberId !== reconnectChannel.phoneNumberId
      )) return c.json({ error: 'a autorizacao da Meta nao corresponde ao canal escolhido' }, 409)

      const exchanged = await exchangeEmbeddedSignupCode({
        appId, appSecret, code: parsed.data.code, graphVersion,
      })
      const { token, tokenExpiresAt } = exchanged
      const discovered = await listEmbeddedSignupPhones({
        wabaId: parsed.data.wabaId, token, graphVersion,
      })
      const waba = await getEmbeddedSignupWaba({
        wabaId: parsed.data.wabaId, token, graphVersion,
      })

      const selected = parsed.data.phoneNumberId
        ? discovered.filter((phone) => phone.id === parsed.data.phoneNumberId)
        : discovered
      if (!selected.length)
        return c.json({ error: 'nenhum numero autorizado foi encontrado nessa WABA' }, 409)
      if (parsed.data.connectionMode === 'coexistence' && selected.some((phone) => phone.isOnBusinessApp !== true))
        return c.json({ error: 'a Meta nao confirmou Coexistencia para o numero selecionado' }, 409)
      if (parsed.data.connectionMode === 'cloud_api_exclusive' && selected.some((phone) => phone.isOnBusinessApp !== false))
        return c.json({ error: 'a Meta ainda identifica o numero como Coexistencia' }, 409)

      const existingAccount = await c.env.DB.prepare(
        'SELECT credential_vault_name FROM whatsapp_accounts WHERE waba_id=?1',
      ).bind(parsed.data.wabaId).first<{ credential_vault_name: string }>()
      recordName = existingAccount?.credential_vault_name ?? `meta_waba_${parsed.data.wabaId}`
      const secrets: MetaSecrets = {
        token, appId, appSecret, verifyToken, callbackUrl, graphVersion, tokenExpiresAt,
      }

      const currentChannels = await Promise.all(selected.map((phone) => db.getByPhoneNumberId(phone.id)))
      if (currentChannels.some((current) => current && current.wabaId !== parsed.data.wabaId))
        throw new EmbeddedSignupError('numero ja pertence a outra WABA nesta instalacao', 409)
      if (currentChannels.some((current) => current?.status === 'offboarded'))
        throw new EmbeddedSignupError('canal autorizado nao pode ser reativado', 409)

      await configureMetaAppWebhookSubscription({
        version: graphVersion, appId, appSecret, callbackUrl, verifyToken,
      })
      await configureMetaWabaWebhookOverride({
        version: graphVersion, wabaId: parsed.data.wabaId, token, callbackUrl, verifyToken,
      })

      for (const phone of selected) {
        await configureMetaPhoneWebhookOverride({
          version: graphVersion, phoneId: phone.id, token, callbackUrl, verifyToken,
        })
        if (parsed.data.connectionMode === 'coexistence') {
          await requestCoexistenceSync({ phoneNumberId: phone.id, token, graphVersion, syncType: 'history' })
          await requestCoexistenceSync({ phoneNumberId: phone.id, token, graphVersion, syncType: 'smb_app_state_sync' })
        }
      }

      await writeVaultJsonWhenIdle(c.env.DB, c.env.SMARTZAP_VAULT_KEY!, recordName, secrets)
      createdVault = !existingAccount
      const channels: WhatsAppChannel[] = []
      for (let index = 0; index < selected.length; index += 1) {
        const phone = selected[index]!
        const current = currentChannels[index]
        if (current) await db.recordAuthorizedReconnect(current.id)
        const channel = current
          ? await db.update(current.id, {
              displayPhoneNumber: phone.displayPhoneNumber ?? current.displayPhoneNumber,
              displayName: phone.displayName ?? current.displayName,
              connectionMode: parsed.data.connectionMode,
            })
          : await db.create({
              wabaId: parsed.data.wabaId,
              businessPortfolioId: waba.businessPortfolioId,
              phoneNumberId: phone.id,
              credentialVaultName: recordName,
              displayPhoneNumber: phone.displayPhoneNumber,
              displayName: phone.displayName,
              connectionMode: parsed.data.connectionMode,
              tokenExpiresAt,
            })
        if (!channel) throw new EmbeddedSignupError('canal autorizado nao pode ser reativado', 409)
        await db.recordBusinessPortfolio(parsed.data.wabaId, waba.businessPortfolioId)
        await db.recordTokenExpiration(parsed.data.wabaId, tokenExpiresAt)
        channels.push(channel)
      }
      return c.json({ channels: channels.map(publicChannel) }, 201)
    } catch (error) {
      if (createdVault && recordName)
        await deleteVaultJsonWhenIdle(c.env.DB, recordName).catch(() => undefined)
      const status = error instanceof EmbeddedSignupError ? error.status : 502
      return c.json({
        error: error instanceof Error ? error.message : 'nao foi possivel concluir o Embedded Signup',
      }, status as 400 | 409 | 502 | 503)
    }
  })
  .get('/', async (c) => {
    const channels = (await whatsappChannelsDb(c.env.DB).list()).map((channel) => ({
      ...channel,
      credentialsConfigured: channel.credentialsConfigured || (
        channel.credentialVaultName === 'meta_credentials' &&
        Boolean(c.env.WHATSAPP_TOKEN && c.env.META_APP_SECRET && c.env.META_VERIFY_TOKEN)
      ),
    }))
    return c.json({ channels: channels.map(publicChannel) })
  })
  .post('/', async (c) => {
    const body = await readJsonBody(c, 12_288)
    if (!body.ok) return c.json({ error: body.error }, body.status)
    const parsed = CreateSchema.safeParse(body.value)
    if (!parsed.success) return c.json({ error: 'dados do canal inválidos' }, 400)

    const db = whatsappChannelsDb(c.env.DB)
    if (await db.getByPhoneNumberId(parsed.data.phoneNumberId))
      return c.json({ error: 'Phone Number ID já cadastrado' }, 409)

    const account = await c.env.DB.prepare(
      'SELECT credential_vault_name FROM whatsapp_accounts WHERE waba_id=?1',
    ).bind(parsed.data.wabaId).first<{ credential_vault_name: string }>()
    if (!account && !parsed.data.credentials)
      return c.json({ error: 'credenciais são obrigatórias para uma nova WABA' }, 400)
    if (account && parsed.data.credentials)
      return c.json({
        error: 'a WABA já possui credenciais; o novo número deve reutilizar o cofre existente',
      }, 409)
    if (parsed.data.credentials && !hasValidVaultKey(c.env.SMARTZAP_VAULT_KEY))
      return c.json({ error: 'cofre de credenciais indisponível' }, 503)

    const recordName = account?.credential_vault_name ?? vaultName(parsed.data.phoneNumberId)
    const callbackUrl = `${new URL(c.req.url).origin}/webhook`
    const secrets: MetaSecrets | null = parsed.data.credentials
      ? { ...parsed.data.credentials, callbackUrl }
      : await getMetaSecrets(c.env, recordName).catch(() => null)
    if (!secrets)
      return c.json({ error: 'credenciais da WABA não estão disponíveis' }, 409)

    let businessPortfolioId: string | null = null
    try {
      const [phones, waba] = await Promise.all([
        listEmbeddedSignupPhones({
          wabaId: parsed.data.wabaId,
          token: secrets.token,
          graphVersion: secrets.graphVersion,
        }),
        account ? Promise.resolve(null) : getEmbeddedSignupWaba({
          wabaId: parsed.data.wabaId,
          token: secrets.token,
          graphVersion: secrets.graphVersion,
        }),
      ])
      const confirmed = phones.find((phone) => phone.id === parsed.data.phoneNumberId)
      if (!confirmed)
        return c.json({ error: 'a Meta não confirmou este número dentro da WABA informada' }, 409)
      if (confirmed.isOnBusinessApp !== false)
        return c.json({
          error: 'a Meta não confirmou Cloud API exclusiva; use o Embedded Signup para Coexistência',
        }, 409)
      businessPortfolioId = waba?.businessPortfolioId ?? null
    } catch (error) {
      return c.json({
        error: error instanceof Error ? error.message : 'não foi possível validar o número na Meta',
      }, 409)
    }
    let createdVault = false
    if (parsed.data.credentials) {
      try {
        await writeVaultJsonWhenIdle(
          c.env.DB,
          c.env.SMARTZAP_VAULT_KEY!,
          recordName,
          secrets,
        )
        createdVault = !account
      } catch (error) {
        return c.json({
          error: error instanceof Error ? error.message : 'não foi possível salvar as credenciais',
        }, 409)
      }
    }

    try {
      await configureMetaAppWebhookSubscription({
        version: secrets.graphVersion,
        appId: secrets.appId,
        appSecret: secrets.appSecret,
        callbackUrl,
        verifyToken: secrets.verifyToken,
      })
      await configureMetaWabaWebhookOverride({
        version: secrets.graphVersion,
        wabaId: parsed.data.wabaId,
        token: secrets.token,
        callbackUrl,
        verifyToken: secrets.verifyToken,
      })
      await configureMetaPhoneWebhookOverride({
        version: secrets.graphVersion,
        phoneId: parsed.data.phoneNumberId,
        token: secrets.token,
        callbackUrl,
        verifyToken: secrets.verifyToken,
      })
      const channel = await db.create({
        ...parsed.data,
        businessPortfolioId,
        credentialVaultName: recordName,
      })
      return c.json({ channel: publicChannel(channel) }, 201)
    } catch (error) {
      if (createdVault) await deleteVaultJsonWhenIdle(c.env.DB, recordName).catch(() => undefined)
      return c.json({
        error: error instanceof Error && error.message === 'PHONE_NUMBER_ALREADY_REGISTERED'
          ? 'Phone Number ID já cadastrado'
          : error instanceof Error ? error.message : 'não foi possível criar o canal',
      }, 409)
    }
  })
  .patch('/:id', async (c) => {
    const body = await readJsonBody(c, 4096)
    if (!body.ok) return c.json({ error: body.error }, body.status)
    const parsed = UpdateSchema.safeParse(body.value)
    if (!parsed.success) return c.json({ error: 'alterações do canal inválidas' }, 400)
    try {
      const channel = await whatsappChannelsDb(c.env.DB).update(c.req.param('id'), parsed.data)
      return channel ? c.json({ channel: publicChannel(channel) }) : c.json({ error: 'canal não encontrado' }, 404)
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      return c.json({
        error: code === 'DEFAULT_CHANNEL_REQUIRED'
          ? 'defina outro canal padrão antes de remover esta preferência'
          : code === 'CHANNEL_REAUTHORIZATION_REQUIRED'
            ? 'reconecte este canal pela autorização oficial da Meta'
          : 'não foi possível atualizar o canal',
      }, 409)
    }
  })
  .put('/:id/manual-token', async (c) => {
    const body = await readJsonBody(c, 4_096)
    if (!body.ok) return c.json({ error: body.error }, body.status)
    const parsed = RenewManualTokenSchema.safeParse(body.value)
    if (!parsed.success) return c.json({ error: 'token ou identidade do aplicativo inválidos' }, 400)
    if (!hasValidVaultKey(c.env.SMARTZAP_VAULT_KEY))
      return c.json({ error: 'cofre de credenciais indisponível' }, 503)

    const db = whatsappChannelsDb(c.env.DB)
    const channel = await db.getById(c.req.param('id'))
    if (!channel || channel.status === 'offboarded')
      return c.json({ error: 'canal não encontrado' }, 404)
    if (channel.connectionMode !== 'cloud_api_exclusive')
      return c.json({ error: 'Coexistência deve ser reconectada pela autorização oficial da Meta' }, 409)

    const current = await getMetaSecrets(c.env, channel.credentialVaultName).catch(() => null)
    if (!current) return c.json({ error: 'credenciais atuais da WABA não foram encontradas' }, 409)
    const appId = parsed.data.appId ?? current.appId
    const appSecret = parsed.data.appSecret ?? current.appSecret

    try {
      const debugUrl = new URL(`https://graph.facebook.com/${current.graphVersion}/debug_token`)
      debugUrl.searchParams.set('input_token', parsed.data.token)
      const debugResponse = await fetch(debugUrl, {
        headers: { Authorization: `Bearer ${appId}|${appSecret}` },
      })
      const debugPayload = await debugResponse.json() as {
        data?: { app_id?: string; is_valid?: boolean }
        error?: { message?: string }
      }
      if (!debugResponse.ok)
        throw new Error(debugPayload.error?.message || 'a Meta rejeitou o App ID ou App Secret')
      if (debugPayload.data?.is_valid !== true || debugPayload.data.app_id !== appId)
        return c.json({ error: 'o token não pertence ao aplicativo informado' }, 409)

      const [phones, siblings] = await Promise.all([
        listEmbeddedSignupPhones({
          wabaId: channel.wabaId,
          token: parsed.data.token,
          graphVersion: current.graphVersion,
        }),
        db.listByWabaId(channel.wabaId),
      ])
      if (siblings.some((sibling) => sibling.connectionMode !== 'cloud_api_exclusive'))
        return c.json({ error: 'esta WABA possui Coexistência; use a reconexão oficial da Meta' }, 409)
      const confirmed = new Map(phones.map((phone) => [phone.id, phone]))
      if (siblings.some((sibling) => !confirmed.has(sibling.phoneNumberId)))
        return c.json({ error: 'o token não possui acesso a todos os números cadastrados nesta WABA' }, 409)
      if (siblings.some((sibling) => confirmed.get(sibling.phoneNumberId)?.isOnBusinessApp !== false))
        return c.json({ error: 'a Meta não confirmou Cloud API exclusiva para todos os números da WABA' }, 409)

      const callbackUrl = `${new URL(c.req.url).origin}/webhook`
      await configureMetaAppWebhookSubscription({
        version: current.graphVersion,
        appId,
        appSecret,
        callbackUrl,
        verifyToken: current.verifyToken,
      })
      await configureMetaWabaWebhookOverride({
        version: current.graphVersion,
        wabaId: channel.wabaId,
        token: parsed.data.token,
        callbackUrl,
        verifyToken: current.verifyToken,
      })
      for (const sibling of siblings) {
        await configureMetaPhoneWebhookOverride({
          version: current.graphVersion,
          phoneId: sibling.phoneNumberId,
          token: parsed.data.token,
          callbackUrl,
          verifyToken: current.verifyToken,
        })
      }

      await writeVaultJsonWhenIdle(c.env.DB, c.env.SMARTZAP_VAULT_KEY!, channel.credentialVaultName, {
        ...current,
        token: parsed.data.token,
        appId,
        appSecret,
        callbackUrl,
        tokenExpiresAt: null,
      })
      await db.recordTokenExpiration(channel.wabaId, null)
      return c.json({ channel: publicChannel((await db.getById(channel.id))!) })
    } catch (error) {
      return c.json({
        error: error instanceof Error ? error.message : 'não foi possível renovar o token',
      }, 409)
    }
  })
  .post('/:id/test', async (c) => {
    const credentials = await getCredentialsForChannelId(c.env, c.req.param('id')).catch(() => null)
    if (!credentials) return c.json({ error: 'canal ativo ou credenciais não encontrados' }, 409)
    const result = await probeMeta(credentials)
    if (result.health) await whatsappChannelsDb(c.env.DB).recordHealth(c.req.param('id'), {
      qualityRating: result.health.qualityRating,
      messagingLimit: result.health.messagingLimit,
      throughputMps: result.health.throughputMps,
      callbackUrl: result.health.effectiveWebhookCallbackUrl,
      callbackVerified: result.health.effectiveWebhookCallbackMatches,
      webhookSubscribed: result.health.webhookSubscribed,
    })
    return c.json(publicProbe(result), result.ok ? 200 : 502)
  })
  .delete('/:id', async (c) => {
    try {
      const channel = await whatsappChannelsDb(c.env.DB).offboard(c.req.param('id'))
      return channel ? c.json({ ok: true }) : c.json({ error: 'canal não encontrado' }, 404)
    } catch (error) {
      return c.json({
        error: error instanceof Error && error.message === 'DEFAULT_CHANNEL_CANNOT_BE_REMOVED'
          ? 'defina outro canal padrão antes de remover este canal'
          : 'não foi possível remover o canal',
      }, 409)
    }
  })
