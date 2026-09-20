import { SELF, env } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settingsDb } from '../src/db/settings'
import { migrateLegacyDefaultChannel, whatsappChannelsDb } from '../src/db/whatsapp-channels'
import { getCredentials, getCredentialsForChannelId, getCredentialsForPhoneNumber } from '../src/whatsapp/credentials'
import { campaignsDb } from '../src/db/campaigns'
import { contactsDb } from '../src/db/contacts'
import { conversationsDb } from '../src/db/conversations'
import { statusEventsDb } from '../src/db/status-events'
import { writeVaultJson } from '../src/security/vault'

const AUTH = { 'x-api-key': 'dev-api-key', 'content-type': 'application/json' }

describe('fundação multicanal do WhatsApp', () => {
  afterEach(() => vi.unstubAllGlobals())
  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM whatsapp_channels').run()
    await env.DB.prepare('DELETE FROM whatsapp_accounts').run()
    await env.DB.prepare("DELETE FROM settings WHERE key IN ('whatsapp_phone_id','whatsapp_waba_id')").run()
    await env.DB.prepare("DELETE FROM secret_vault WHERE name='meta_embedded_signup_app'").run()
  })

  it('migra o par legado para uma WABA e um canal padrão sem apagar os campos antigos', async () => {
    const settings = settingsDb(env.DB)
    await settings.set('whatsapp_phone_id', '511348432058853')
    await settings.set('whatsapp_waba_id', '537170982802449')

    const first = await migrateLegacyDefaultChannel(env.DB)
    const second = await migrateLegacyDefaultChannel(env.DB)

    expect(first).toMatchObject({
      id: 'phone_511348432058853',
      accountId: 'waba_537170982802449',
      phoneNumberId: '511348432058853',
      wabaId: '537170982802449',
      credentialVaultName: 'meta_credentials',
      connectionMode: 'cloud_api_exclusive',
      isDefault: true,
      status: 'active',
    })
    expect(second).toEqual(first)
    expect(await settings.get('whatsapp_phone_id')).toBe('511348432058853')
    expect(await settings.get('whatsapp_waba_id')).toBe('537170982802449')
    expect(await env.DB.prepare('SELECT COUNT(*) n FROM whatsapp_accounts').first()).toEqual({ n: 1 })
    expect(await env.DB.prepare('SELECT COUNT(*) n FROM whatsapp_channels').first()).toEqual({ n: 1 })
  })

  it('resolve credenciais pelo canal padrão e permite localizar outro canal pelo Phone ID', async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name)
         VALUES('account-a','22222','meta_credentials'),
               ('account-b','33333','meta_credentials'),
               ('account-c','55555','meta_phone_missing')`,
      ),
      env.DB.prepare(
        `INSERT INTO whatsapp_channels(id,account_id,phone_number_id,connection_mode,is_default,status)
         VALUES('channel-a','account-a','11111','cloud_api_exclusive',1,'active'),
               ('channel-b','account-b','44444','coexistence',0,'active'),
               ('channel-c','account-c','66666','cloud_api_exclusive',0,'active')`,
      ),
    ])

    const credentials = await getCredentials({ ...env, WHATSAPP_TOKEN: 'token-binding' })
    expect(credentials).toMatchObject({
      phoneId: '11111',
      wabaId: '22222',
      channelId: 'channel-a',
      accountId: 'account-a',
      connectionMode: 'cloud_api_exclusive',
      token: 'token-binding',
    })
    expect(await whatsappChannelsDb(env.DB).getByPhoneNumberId('44444')).toMatchObject({
      id: 'channel-b',
      wabaId: '33333',
      connectionMode: 'coexistence',
      isDefault: false,
    })
    expect(await getCredentialsForPhoneNumber(
      { ...env, WHATSAPP_TOKEN: 'token-binding' },
      '44444',
      '33333',
    )).toMatchObject({
      phoneId: '44444',
      wabaId: '33333',
      channelId: 'channel-b',
      connectionMode: 'coexistence',
      token: 'token-binding',
    })
    expect(await getCredentialsForPhoneNumber(
      { ...env, WHATSAPP_TOKEN: 'token-binding' },
      '44444',
      'waba-incorreta',
    )).toBeNull()
    expect(await getCredentialsForPhoneNumber(
      { ...env, WHATSAPP_TOKEN: 'token-binding' },
      '66666',
      '55555',
    )).toBeNull()
  })

  it('não usa uma credencial expirada e expõe a validade sem revelar o token', async () => {
    const vaultName = 'meta_expired_account'
    const token = `expired-${crypto.randomUUID()}-token`
    const tokenExpiresAt = new Date(Date.now() - 60_000).toISOString()
    await writeVaultJson(env.DB, env.SMARTZAP_VAULT_KEY!, vaultName, {
      token,
      appId: '1078636829519892',
      appSecret: 'expired-app-secret',
      verifyToken: 'expired-verify-token',
      callbackUrl: 'https://smartzap.example/webhook',
      graphVersion: 'v26.0',
      tokenExpiresAt,
    })
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name,token_expires_at)
         VALUES('expired-account','537170982802449',?1,?2)`,
      ).bind(vaultName, tokenExpiresAt),
      env.DB.prepare(
        `INSERT INTO whatsapp_channels(
           id,account_id,phone_number_id,connection_mode,is_default,status
         ) VALUES('expired-channel','expired-account','511348432058853','coexistence',1,'active')`,
      ),
    ])

    expect(await getCredentialsForPhoneNumber(env, '511348432058853')).toBeNull()
    const response = await SELF.fetch('https://x.com/api/whatsapp-channels', { headers: AUTH })
    const raw = await response.text()
    expect(raw).not.toContain(token)
    expect(JSON.parse(raw)).toMatchObject({ channels: [{
      id: 'expired-channel', tokenExpiresAt, authorizationStatus: 'expired',
    }] })
  })

  it('não reativa pelo fallback legado um canal padrão pausado', async () => {
    const settings = settingsDb(env.DB)
    await settings.set('whatsapp_phone_id', '511348432058853')
    await settings.set('whatsapp_waba_id', '537170982802449')
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name)
         VALUES('paused-account','537170982802449','meta_credentials')`,
      ),
      env.DB.prepare(
        `INSERT INTO whatsapp_channels(
           id,account_id,phone_number_id,connection_mode,is_default,status
         ) VALUES(
           'paused-channel','paused-account','511348432058853',
           'cloud_api_exclusive',1,'paused'
         )`,
      ),
    ])

    expect(await getCredentials({ ...env, WHATSAPP_TOKEN: 'token-binding' })).toBeNull()
  })

  it('não restaura o número singleton antigo depois que o operador troca o canal padrão', async () => {
    const settings = settingsDb(env.DB)
    await settings.set('whatsapp_phone_id', '511348432058853')
    await settings.set('whatsapp_waba_id', '537170982802449')
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name)
         VALUES
           ('legacy-old-account','537170982802449','meta_credentials'),
           ('materialized-new-account','662637106531691','meta_credentials')`,
      ),
      env.DB.prepare(
        `INSERT INTO whatsapp_channels(
           id,account_id,phone_number_id,connection_mode,is_default,status
         ) VALUES
           ('legacy-old-channel','legacy-old-account','511348432058853','cloud_api_exclusive',0,'paused'),
           ('materialized-new-channel','materialized-new-account','618463894688226','cloud_api_exclusive',1,'active')`,
      ),
    ])

    expect(await whatsappChannelsDb(env.DB).getDefault()).toMatchObject({
      id: 'materialized-new-channel',
      phoneNumberId: '618463894688226',
      wabaId: '662637106531691',
      status: 'active',
    })
    expect(await whatsappChannelsDb(env.DB).getById('legacy-old-channel')).toMatchObject({
      isDefault: false,
      status: 'paused',
    })
  })

  it('exige nova autorizacao Meta para reativar canal desconectado ou com erro', async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name)
         VALUES('reauth-account','70000000001','meta_credentials')`,
      ),
      env.DB.prepare(
        `INSERT INTO whatsapp_channels(
           id,account_id,phone_number_id,connection_mode,is_default,status
         ) VALUES
           ('reauth-disconnected','reauth-account','70000000002','coexistence',1,'disconnected'),
           ('reauth-error','reauth-account','70000000003','cloud_api_exclusive',0,'error')`,
      ),
    ])

    for (const id of ['reauth-disconnected', 'reauth-error']) {
      const response = await SELF.fetch(`https://x.com/api/whatsapp-channels/${id}`, {
        method: 'PATCH', headers: AUTH, body: JSON.stringify({ status: 'active' }),
      })
      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({
        error: 'reconecte este canal pela autorização oficial da Meta',
      })
    }
    expect(await whatsappChannelsDb(env.DB).getById('reauth-disconnected'))
      .toMatchObject({ status: 'disconnected' })
    expect(await whatsappChannelsDb(env.DB).getById('reauth-error'))
      .toMatchObject({ status: 'error' })
  })

  it('executa o health e conta templates no canal explicitamente selecionado', async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name)
         VALUES('health-account-a','22222','meta_credentials'),
               ('health-account-b','33333','meta_credentials')`,
      ),
      env.DB.prepare(
        `INSERT INTO whatsapp_channels(id,account_id,phone_number_id,is_default,status)
         VALUES('health-channel-a','health-account-a','11111',1,'active'),
               ('health-channel-b','health-account-b','44444',0,'active')`,
      ),
      env.DB.prepare(
        `INSERT INTO templates(account_id,name,language,category,status,components)
         VALUES('health-account-a','health_a','pt_BR','UTILITY','APPROVED','[]'),
               ('health-account-b','health_b','pt_BR','UTILITY','APPROVED','[]')`,
      ),
    ])
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      calls.push(String(input))
      return new Response(JSON.stringify({ error: { code: 190, message: 'Token inválido' } }), { status: 401 })
    }))

    const response = await SELF.fetch(
      'https://x.com/api/settings/health?channelId=health-channel-b',
      { headers: AUTH },
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ metaConfigured: true, approvedTemplates: 1 })
    expect(calls.some((url) => url.includes('/44444'))).toBe(true)
    expect(calls.some((url) => url.includes('/11111'))).toBe(false)
  })

  it('isola os campos obrigatorios do webhook pelo modo do canal diagnosticado', async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name)
         VALUES('health-mode-account-a','22222','meta_credentials'),
               ('health-mode-account-b','33333','meta_credentials')`,
      ),
      env.DB.prepare(
        `INSERT INTO whatsapp_channels(id,account_id,phone_number_id,connection_mode,is_default,status)
         VALUES('health-mode-cloud','health-mode-account-a','11111','cloud_api_exclusive',1,'active'),
               ('health-mode-coex','health-mode-account-b','44444','coexistence',0,'active')`,
      ),
    ])
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/debug_token')) return Response.json({ data: {
        app_id: '123456789', is_valid: true, type: 'SYSTEM_USER',
        scopes: ['whatsapp_business_management', 'whatsapp_business_messaging'],
      } })
      if (url.includes('/123456789/subscriptions')) return Response.json({ data: [{
        object: 'whatsapp_business_account', active: true,
        fields: [
          'messages', 'user_preferences', 'message_template_status_update',
          'account_update', 'business_capability_update', 'phone_number_quality_update',
          'template_category_update', 'flows',
        ],
      }] })
      if (url.includes('/22222/phone_numbers')) return Response.json({ data: [{ id: '11111' }] })
      if (url.includes('/33333/phone_numbers')) return Response.json({ data: [{ id: '44444' }] })
      if (url.includes('/22222/subscribed_apps') || url.includes('/33333/subscribed_apps'))
        return Response.json({ data: [{
          whatsapp_business_api_data: { id: '123456789' },
          override_callback_uri: 'https://x.com/webhook',
        }] })
      if (url.includes('/11111?') || url.includes('/44444?')) return Response.json({
        id: url.includes('/11111?') ? '11111' : '44444', status: 'CONNECTED',
        platform_type: 'CLOUD_API', account_mode: 'LIVE', quality_rating: 'GREEN',
        webhook_configuration: { whatsapp_business_account: 'https://x.com/webhook' },
      })
      if (url.includes('/22222?')) return Response.json({ id: '22222' })
      if (url.includes('/33333?')) return Response.json({ id: '33333' })
      return Response.json({ error: { code: 100, message: `Unexpected ${url}` } }, { status: 400 })
    }))

    const cloud = await SELF.fetch(
      'https://x.com/api/settings/health?channelId=health-mode-cloud',
      { headers: AUTH },
    )
    expect(cloud.status).toBe(200)
    expect(await cloud.json()).toMatchObject({
      webhookConfigured: true,
      meta: { appWebhookRequiredFieldsPresent: true, appWebhookMissingFields: [] },
    })

    const coexistence = await SELF.fetch(
      'https://x.com/api/settings/health?channelId=health-mode-coex',
      { headers: AUTH },
    )
    expect(coexistence.status).toBe(200)
    expect(await coexistence.json()).toMatchObject({
      webhookConfigured: false,
      meta: { appWebhookRequiredFieldsPresent: false, appWebhookMissingFields: [
        'history', 'smb_app_state_sync', 'smb_message_echoes',
      ] },
    })
  })

  it('grava a referência de canal em campanha, conversa, mensagem e status', async () => {
    const settings = settingsDb(env.DB)
    await settings.set('whatsapp_phone_id', '11111')
    await settings.set('whatsapp_waba_id', '22222')
    const channel = await migrateLegacyDefaultChannel(env.DB)
    expect(channel).not.toBeNull()

    const campaign = await campaignsDb(env.DB).create({ name: 'Canal explícito', template_name: 'hello_world' })
    expect(campaign.channel_id).toBe(channel!.id)
    const suffix = String(Math.floor(Math.random() * 90_000_000) + 10_000_000)
    const contact = await contactsDb(env.DB).ensureInboundContact({
      phone: `+55119${suffix}`, waId: `55119${suffix}`, profileName: 'Multicanal',
    })
    const inbound = await conversationsDb(env.DB).ingestInbound(contact, {
      id: `wamid.${crypto.randomUUID()}`,
      phoneNumberId: channel!.phoneNumberId,
      channelId: channel!.id,
      messageType: 'text',
      textBody: 'Olá',
      timestamp: 1_789_000_000,
    })
    await statusEventsDb(env.DB).insertMany([{
      event_kind: 'message_status', event_key: crypto.randomUUID(),
      waba_id: channel!.wabaId, phone_number_id: channel!.phoneNumberId,
      channel_id: channel!.id, message_id: 'wamid.outbound', status: 'delivered', raw: '{}',
    }])
    expect(await env.DB.prepare('SELECT channel_id FROM conversations WHERE id=?1').bind(inbound.conversationId).first())
      .toEqual({ channel_id: channel!.id })
    expect(await env.DB.prepare('SELECT channel_id FROM conversation_messages WHERE conversation_id=?1').bind(inbound.conversationId).first())
      .toEqual({ channel_id: channel!.id })
    expect(await env.DB.prepare("SELECT channel_id FROM status_events WHERE message_id='wamid.outbound'").first())
      .toEqual({ channel_id: channel!.id })
  })

  it('gerencia canais pela API sem devolver nem persistir credenciais em texto puro', async () => {
    const token = `EA-channel-${crypto.randomUUID()}-token`
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/debug_token')) return Response.json({ data: {
        app_id: '1078636829519892', is_valid: true,
      } })
      if (url.includes('/537170982802449?') && url.includes('owner_business_info'))
        return Response.json({ owner_business_info: { id: '524720832487556' } })
      if (url.includes('/537170982802449/phone_numbers')) return Response.json({ data: [
        { id: '511348432058853', is_on_biz_app: false, platform_type: 'CLOUD_API' },
        { id: '618463894688226', is_on_biz_app: false, platform_type: 'CLOUD_API' },
      ] })
      return Response.json({ success: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    const created = await SELF.fetch('https://x.com/api/whatsapp-channels', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({
        wabaId: '537170982802449', phoneNumberId: '511348432058853',
        displayPhoneNumber: '+55 11 4040-2566', displayName: 'Principal',
        connectionMode: 'cloud_api_exclusive',
        credentials: {
          token, appId: '1078636829519892', appSecret: 'segredo-de-teste',
          verifyToken: 'verify-de-teste', graphVersion: 'v25.0',
        },
      }),
    })
    expect(created.status).toBe(201)
    const createdRaw = await created.text()
    expect(createdRaw).not.toContain(token)
    expect(createdRaw).not.toContain('credentialVaultName')
    expect(createdRaw).not.toContain('accountId')
    expect(createdRaw).not.toContain('meta_phone_511348432058853')
    expect(JSON.parse(createdRaw)).toMatchObject({ channel: {
      id: 'phone_511348432058853', isDefault: true, credentialsConfigured: true,
      businessPortfolioId: '524720832487556',
    } })

    const vault = await env.DB.prepare(
      "SELECT ciphertext FROM secret_vault WHERE name='meta_phone_511348432058853'",
    ).first<{ ciphertext: string }>()
    expect(vault?.ciphertext).toBeTruthy()
    expect(vault?.ciphertext).not.toContain(token)

    const renewedToken = `EA-renewed-${crypto.randomUUID()}-token`
    const renewed = await SELF.fetch('https://x.com/api/whatsapp-channels/phone_511348432058853/manual-token', {
      method: 'PUT', headers: AUTH, body: JSON.stringify({ token: renewedToken }),
    })
    expect(renewed.status).toBe(200)
    const renewedRaw = await renewed.text()
    expect(renewedRaw).not.toContain(renewedToken)
    expect(await getCredentialsForChannelId(env, 'phone_511348432058853')).toMatchObject({
      token: renewedToken, phoneId: '511348432058853', wabaId: '537170982802449',
      appId: '1078636829519892', appSecret: 'segredo-de-teste', verifyToken: 'verify-de-teste',
    })

    const correctedAppSecret = 'segredo-corrigido-de-teste'
    const correctedApp = await SELF.fetch('https://x.com/api/whatsapp-channels/phone_511348432058853/manual-token', {
      method: 'PUT', headers: AUTH, body: JSON.stringify({
        token: renewedToken, appId: '1078636829519892', appSecret: correctedAppSecret,
      }),
    })
    expect(correctedApp.status).toBe(200)
    expect(await getCredentialsForChannelId(env, 'phone_511348432058853')).toMatchObject({
      token: renewedToken, appId: '1078636829519892', appSecret: correctedAppSecret,
      verifyToken: 'verify-de-teste',
    })
    const renewedVault = await env.DB.prepare(
      "SELECT ciphertext FROM secret_vault WHERE name='meta_phone_511348432058853'",
    ).first<{ ciphertext: string }>()

    fetchMock.mockImplementationOnce(async () => Response.json({ data: [] }))
    const rejectedRenewal = await SELF.fetch('https://x.com/api/whatsapp-channels/phone_511348432058853/manual-token', {
      method: 'PUT', headers: AUTH,
      body: JSON.stringify({ token: `EA-wrong-${crypto.randomUUID()}-token` }),
    })
    expect(rejectedRenewal.status).toBe(409)
    expect(await getCredentialsForChannelId(env, 'phone_511348432058853')).toMatchObject({ token: renewedToken })

    const overwriteSibling = await SELF.fetch('https://x.com/api/whatsapp-channels', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({
        wabaId: '537170982802449', phoneNumberId: '700000000000001',
        connectionMode: 'cloud_api_exclusive',
        credentials: {
          token: `outro-${crypto.randomUUID()}-token`, appId: '1078636829519892',
          appSecret: 'outro-segredo-de-teste', verifyToken: 'outro-verify-token',
          graphVersion: 'v25.0',
        },
      }),
    })
    expect(overwriteSibling.status).toBe(409)
    expect(await overwriteSibling.json()).toEqual({
      error: 'a WABA já possui credenciais; o novo número deve reutilizar o cofre existente',
    })
    expect(await whatsappChannelsDb(env.DB).getByPhoneNumberId('700000000000001')).toBeNull()
    expect(await env.DB.prepare(
      "SELECT ciphertext FROM secret_vault WHERE name='meta_phone_511348432058853'",
    ).first()).toEqual(renewedVault)

    const wrongWabaPhone = await SELF.fetch('https://x.com/api/whatsapp-channels', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({
        wabaId: '537170982802449', phoneNumberId: '700000000000002',
        connectionMode: 'cloud_api_exclusive',
      }),
    })
    expect(wrongWabaPhone.status).toBe(409)
    expect(await wrongWabaPhone.json()).toEqual({
      error: 'a Meta não confirmou este número dentro da WABA informada',
    })
    expect(await whatsappChannelsDb(env.DB).getByPhoneNumberId('700000000000002')).toBeNull()

    const second = await SELF.fetch('https://x.com/api/whatsapp-channels', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({
        wabaId: '537170982802449', phoneNumberId: '618463894688226',
        displayName: 'Secundário', connectionMode: 'cloud_api_exclusive', isDefault: true,
      }),
    })
    expect(second.status).toBe(201)
    expect(await second.json()).toMatchObject({ channel: {
      id: 'phone_618463894688226', isDefault: true, connectionMode: 'cloud_api_exclusive',
    } })
    const configuredUrls = fetchMock.mock.calls.map(([input]) => String(input))
    expect(configuredUrls.some((url) => url.includes('/1078636829519892/subscriptions'))).toBe(true)
    expect(configuredUrls.some((url) => url.includes('/537170982802449/subscribed_apps'))).toBe(true)
    expect(configuredUrls.some((url) => url.includes('/511348432058853'))).toBe(true)
    expect(configuredUrls.some((url) => url.includes('/618463894688226'))).toBe(true)

    const unsafeManualCoexistence = await SELF.fetch('https://x.com/api/whatsapp-channels', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({
        wabaId: '537170982802449', phoneNumberId: '777777777777777',
        displayName: 'Coexistência falsa', connectionMode: 'coexistence',
      }),
    })
    expect(unsafeManualCoexistence.status).toBe(400)
    expect(await whatsappChannelsDb(env.DB).getByPhoneNumberId('777777777777777')).toBeNull()

    const paused = await SELF.fetch('https://x.com/api/whatsapp-channels/phone_511348432058853', {
      method: 'PATCH', headers: AUTH,
      body: JSON.stringify({ status: 'paused', displayName: 'Pausado' }),
    })
    expect(paused.status).toBe(200)
    expect(await paused.json()).toMatchObject({ channel: { status: 'paused', displayName: 'Pausado' } })

    const unsafeModeChange = await SELF.fetch('https://x.com/api/whatsapp-channels/phone_511348432058853', {
      method: 'PATCH', headers: AUTH,
      body: JSON.stringify({ connectionMode: 'coexistence' }),
    })
    expect(unsafeModeChange.status).toBe(400)
    expect(await whatsappChannelsDb(env.DB).getById('phone_511348432058853'))
      .toMatchObject({ connectionMode: 'cloud_api_exclusive' })

    const health = await whatsappChannelsDb(env.DB).recordHealth('phone_511348432058853', {
      qualityRating: 'GREEN', messagingLimit: 'TIER_100K', throughputMps: 80,
      callbackUrl: 'https://smartzap.example/webhook', callbackVerified: true,
      webhookSubscribed: true,
    })
    expect(health).toMatchObject({
      qualityRating: 'GREEN', messagingLimit: 'TIER_100K', throughput: 80,
      callbackUrl: 'https://smartzap.example/webhook',
      callbackVerifiedAt: expect.any(String), subscriptionStatus: 'subscribed',
    })
    expect(await whatsappChannelsDb(env.DB).recordHealth('phone_511348432058853', {
      qualityRating: 'YELLOW', messagingLimit: 'TIER_10K', throughputMps: null,
      callbackUrl: 'https://outro.example/webhook', callbackVerified: false,
      webhookSubscribed: false,
    })).toMatchObject({
      qualityRating: 'YELLOW', messagingLimit: 'TIER_10K', throughput: null,
      callbackVerifiedAt: null, subscriptionStatus: 'unsubscribed',
    })

    const removed = await SELF.fetch('https://x.com/api/whatsapp-channels/phone_511348432058853', {
      method: 'DELETE', headers: AUTH,
    })
    expect(removed.status).toBe(200)
    const removeDefault = await SELF.fetch('https://x.com/api/whatsapp-channels/phone_618463894688226', {
      method: 'DELETE', headers: AUTH,
    })
    expect(removeDefault.status).toBe(409)

    const listed = await SELF.fetch('https://x.com/api/whatsapp-channels', { headers: AUTH })
    const listedRaw = await listed.text()
    expect(listedRaw).not.toContain(token)
    expect(listedRaw).not.toContain('credentialVaultName')
    expect(listedRaw).not.toContain('accountId')
    expect(listedRaw).not.toContain('meta_phone_511348432058853')
    expect(JSON.parse(listedRaw)).toMatchObject({ channels: [{
      id: 'phone_618463894688226', isDefault: true, credentialsConfigured: true,
    }] })
  })

  it('exige credenciais para a primeira conexão de uma WABA', async () => {
    const response = await SELF.fetch('https://x.com/api/whatsapp-channels', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({
        wabaId: '999999999', phoneNumberId: '888888888',
        connectionMode: 'cloud_api_exclusive',
      }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'credenciais são obrigatórias para uma nova WABA' })
  })

  it('recusa alterar o singleton legado depois da migração para canais', async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name) VALUES('account-guard','22222','meta_credentials')",
      ),
      env.DB.prepare(
        `INSERT INTO whatsapp_channels(id,account_id,phone_number_id,connection_mode,is_default,status)
         VALUES('channel-guard','account-guard','11111','cloud_api_exclusive',1,'active')`,
      ),
    ])
    const response = await SELF.fetch('https://x.com/api/settings', {
      method: 'PUT', headers: AUTH,
      body: JSON.stringify({ whatsapp_phone_id: '33333', whatsapp_waba_id: '44444' }),
    })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: 'Esta instalação já usa Canais WhatsApp; altere número e WABA pela gestão de canais.',
      code: 'WHATSAPP_CHANNELS_REQUIRED',
    })
    expect(await whatsappChannelsDb(env.DB).getDefault()).toMatchObject({
      id: 'channel-guard', phoneNumberId: '11111', wabaId: '22222',
    })
  })

  it('conclui Embedded Signup no servidor sem devolver token e inicia a Coexistencia', async () => {
    const token = `EA-embedded-${crypto.randomUUID()}-token`
    const calls: Array<{ url: string; method: string; body: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? init.body : ''
      calls.push({ url, method, body })
      if (url.includes('/oauth/access_token')) return Response.json({ access_token: token, expires_in: 5_184_000 })
      if (url.includes('/537170982802449/phone_numbers')) return Response.json({ data: [{
        id: '511348432058853', display_phone_number: '+55 11 4040-2566',
        verified_name: 'SmartZap', platform_type: 'CLOUD_API', is_on_biz_app: true,
      }] })
      if (url.includes('/537170982802449?') && url.includes('owner_business_info'))
        return Response.json({ owner_business_info: { id: '524720832487556' } })
      return Response.json({ success: true, request_id: crypto.randomUUID() })
    }))

    const config = await SELF.fetch('https://x.com/api/whatsapp-channels/embedded-signup/config', { headers: AUTH })
    expect(await config.json()).toMatchObject({
      enabled: true, appId: '123456789', configId: '987654321', graphVersion: 'v25.0',
    })
    const response = await SELF.fetch('https://x.com/api/whatsapp-channels/embedded-signup/complete', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({
        code: `authorization-code-${crypto.randomUUID()}`,
        wabaId: '537170982802449', phoneNumberId: '511348432058853',
        connectionMode: 'coexistence',
      }),
    })
    expect(response.status).toBe(201)
    const raw = await response.text()
    expect(raw).not.toContain(token)
    expect(raw).not.toContain('credentialVaultName')
    expect(raw).not.toContain('accountId')
    expect(raw).not.toContain('meta_waba_537170982802449')
    expect(JSON.parse(raw)).toMatchObject({ channels: [{
      id: 'phone_511348432058853', wabaId: '537170982802449',
      businessPortfolioId: '524720832487556',
      phoneNumberId: '511348432058853', connectionMode: 'coexistence',
      historySyncStatus: 'pending', contactSyncStatus: 'pending',
    }] })
    expect(calls.some((call) => call.url.includes('/123456789/subscriptions'))).toBe(true)
    expect(calls.some((call) => call.url.includes('/537170982802449/subscribed_apps'))).toBe(true)
    expect(calls.filter((call) => call.url.includes('/511348432058853/smb_app_data')).map((call) => JSON.parse(call.body).sync_type))
      .toEqual(['history', 'smb_app_state_sync'])
    const vault = await env.DB.prepare(
      "SELECT ciphertext FROM secret_vault WHERE name='meta_waba_537170982802449'",
    ).first<{ ciphertext: string }>()
    expect(vault?.ciphertext).toBeTruthy()
    expect(vault?.ciphertext).not.toContain(token)
    expect(await env.DB.prepare(
      "SELECT business_portfolio_id,token_expires_at FROM whatsapp_accounts WHERE waba_id='537170982802449'",
    ).first()).toEqual({
      business_portfolio_id: '524720832487556',
      token_expires_at: expect.any(String),
    })

    const listedWithExpiry = await SELF.fetch('https://x.com/api/whatsapp-channels', { headers: AUTH })
    expect(await listedWithExpiry.json()).toMatchObject({ channels: [{
      phoneNumberId: '511348432058853', tokenExpiresAt: expect.any(String),
    }] })

    await whatsappChannelsDb(env.DB).update('phone_511348432058853', {
      status: 'disconnected', connectionMode: 'cloud_api_exclusive',
    })
    const reconnected = await SELF.fetch('https://x.com/api/whatsapp-channels/embedded-signup/complete', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({
        code: `authorization-code-${crypto.randomUUID()}`,
        wabaId: '537170982802449', phoneNumberId: '511348432058853',
        reconnectChannelId: 'phone_511348432058853',
        connectionMode: 'coexistence',
      }),
    })
    expect(reconnected.status).toBe(201)
    expect(await reconnected.json()).toMatchObject({ channels: [{
      id: 'phone_511348432058853', status: 'active', connectionMode: 'coexistence',
      historySyncStatus: 'pending', contactSyncStatus: 'pending',
    }] })
    expect(await env.DB.prepare(
      "SELECT reconnected_at FROM whatsapp_channels WHERE id='phone_511348432058853'",
    ).first()).toEqual({ reconnected_at: expect.any(String) })
    expect((await whatsappChannelsDb(env.DB).list()).filter((channel) =>
      channel.phoneNumberId === '511348432058853')).toHaveLength(1)

    const wrongTarget = await SELF.fetch('https://x.com/api/whatsapp-channels/embedded-signup/complete', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({
        code: `authorization-code-${crypto.randomUUID()}`,
        wabaId: '537170982802449', phoneNumberId: '511348432058854',
        reconnectChannelId: 'phone_511348432058853',
        connectionMode: 'coexistence',
      }),
    })
    expect(wrongTarget.status).toBe(409)
    expect(await wrongTarget.json()).toMatchObject({
      error: 'a autorizacao da Meta nao corresponde ao canal escolhido',
    })

    const falseExclusive = await SELF.fetch('https://x.com/api/whatsapp-channels/embedded-signup/complete', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({
        code: `authorization-code-${crypto.randomUUID()}`,
        wabaId: '537170982802449', phoneNumberId: '511348432058853',
        reconnectChannelId: 'phone_511348432058853',
        connectionMode: 'cloud_api_exclusive',
      }),
    })
    expect(falseExclusive.status).toBe(409)
    expect(await falseExclusive.json()).toMatchObject({
      error: 'a Meta ainda identifica o numero como Coexistencia',
    })

    await env.DB.prepare(
      "UPDATE whatsapp_channels SET status='offboarded' WHERE id='phone_511348432058853'",
    ).run()
    const callsBeforeRemovedTarget = calls.length
    const removedTarget = await SELF.fetch('https://x.com/api/whatsapp-channels/embedded-signup/complete', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({
        code: `authorization-code-${crypto.randomUUID()}`,
        wabaId: '537170982802449', phoneNumberId: '511348432058853',
        reconnectChannelId: 'phone_511348432058853',
        connectionMode: 'coexistence',
      }),
    })
    expect(removedTarget.status).toBe(409)
    expect(await removedTarget.json()).toMatchObject({
      error: 'canal autorizado nao pode ser reativado',
    })
    expect(calls).toHaveLength(callsBeforeRemovedTarget)
  })

  it('guarda a configuracao do app proprio no cofre sem devolver secrets', async () => {
    const appSecret = `app-secret-${crypto.randomUUID()}`
    const verifyToken = `verify-${crypto.randomUUID()}`
    const response = await SELF.fetch('https://x.com/api/whatsapp-channels/embedded-signup/config', {
      method: 'PUT', headers: AUTH,
      body: JSON.stringify({
        appId: '1078636829519892', configId: '2879339115760294',
        appSecret, verifyToken, graphVersion: 'v26.0',
      }),
    })
    expect(response.status).toBe(200)
    const raw = await response.text()
    expect(raw).not.toContain(appSecret)
    expect(raw).not.toContain(verifyToken)
    expect(JSON.parse(raw)).toEqual({
      enabled: true, appId: '1078636829519892', configId: '2879339115760294',
      graphVersion: 'v26.0', reason: null,
    })
    const stored = await env.DB.prepare(
      "SELECT ciphertext FROM secret_vault WHERE name='meta_embedded_signup_app'",
    ).first<{ ciphertext: string }>()
    expect(stored?.ciphertext).toBeTruthy()
    expect(stored?.ciphertext).not.toContain(appSecret)
    expect(stored?.ciphertext).not.toContain(verifyToken)
  })

  it('reutiliza os segredos protegidos quando o App ID existente corresponde', async () => {
    const appSecret = `app-secret-${crypto.randomUUID()}`
    const verifyToken = `verify-${crypto.randomUUID()}`
    await writeVaultJson(env.DB, env.SMARTZAP_VAULT_KEY!, 'meta_credentials', {
      token: `EA-existing-${crypto.randomUUID()}`,
      appId: '2879339115760294', appSecret, verifyToken,
      callbackUrl: 'https://smartzap.example/webhook', graphVersion: 'v26.0',
    })
    const response = await SELF.fetch('https://x.com/api/whatsapp-channels/embedded-signup/config', {
      method: 'PUT', headers: AUTH,
      body: JSON.stringify({
        appId: '2879339115760294', configId: '1110774474731950',
        graphVersion: 'v26.0', reuseExistingCredentials: true,
      }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      enabled: true, appId: '2879339115760294', configId: '1110774474731950',
      graphVersion: 'v26.0', reason: null,
    })
    const stored = await env.DB.prepare(
      "SELECT ciphertext FROM secret_vault WHERE name='meta_embedded_signup_app'",
    ).first<{ ciphertext: string }>()
    expect(stored?.ciphertext).toBeTruthy()
    expect(stored?.ciphertext).not.toContain(appSecret)
    expect(stored?.ciphertext).not.toContain(verifyToken)
  })

  it('nao reutiliza segredos de outro App ID', async () => {
    await writeVaultJson(env.DB, env.SMARTZAP_VAULT_KEY!, 'meta_credentials', {
      token: `EA-existing-${crypto.randomUUID()}`,
      appId: '2879339115760294', appSecret: 'existing-secret', verifyToken: 'existing-verify',
      callbackUrl: 'https://smartzap.example/webhook', graphVersion: 'v26.0',
    })
    const response = await SELF.fetch('https://x.com/api/whatsapp-channels/embedded-signup/config', {
      method: 'PUT', headers: AUTH,
      body: JSON.stringify({
        appId: '1078636829519892', configId: '1110774474731950',
        graphVersion: 'v26.0', reuseExistingCredentials: true,
      }),
    })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'as credenciais atuais nao pertencem a este App ID' })
  })
})
