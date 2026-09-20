import { SELF, env } from 'cloudflare:test'
import { describe, expect, it, vi, afterEach } from 'vitest'
import { getCredentials } from '../src/whatsapp/credentials'
import { settingsDb } from '../src/db/settings'
import { templatesDb } from '../src/db/templates'
import { templateDraftsDb } from '../src/db/template-drafts'
import { templateRequiresParameters } from '../src/domain/template'
import { contactsDb } from '../src/db/contacts'

const AUTH = { 'x-api-key': 'dev-api-key', 'content-type': 'application/json' }
afterEach(() => vi.unstubAllGlobals())
const activeAccountId = async () => (await getCredentials(env))?.accountId ?? ''

describe('credentials', () => {
  it('persiste a configuração da Central de IA sem aceitar campos desconhecidos', async () => {
    const current = await SELF.fetch('https://x.com/api/settings/ai-center', { headers: AUTH })
    const config = await current.json() as Record<string, unknown>
    expect(config.generateFlowForm).toBe(true)
    const saved = await SELF.fetch('https://x.com/api/settings/ai-center', {
      method: 'PUT', headers: AUTH, body: JSON.stringify({ ...config, strategyUtility: 'Somente fatos transacionais.' }),
    })
    expect(saved.status).toBe(200)
    expect((await saved.json() as { strategyUtility: string }).strategyUtility).toBe('Somente fatos transacionais.')
    const invalid = await SELF.fetch('https://x.com/api/settings/ai-center', {
      method: 'PUT', headers: AUTH, body: JSON.stringify({ ...config, secret: 'não aceitar' }),
    })
    expect(invalid.status).toBe(400)
  })

  it('salva, normaliza, consulta e remove o contato de teste', async () => {
    const saved = await SELF.fetch('https://x.com/api/settings/test-contact', {
      method: 'PUT', headers: AUTH, body: JSON.stringify({ name: 'Teste', phone: '55 (11) 99999-9999' }),
    })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({ contact: { name: 'Teste', phone: '+5511999999999' } })
    const ensured = await SELF.fetch('https://x.com/api/settings/test-contact/ensure', {
      method: 'POST', headers: AUTH,
    })
    expect(ensured.status).toBe(200)
    const recipient = await contactsDb(env.DB).getByPhone('+5511999999999')
    expect(recipient?.status).toBe('opt_in')
    const read = await SELF.fetch('https://x.com/api/settings/test-contact', { headers: AUTH })
    expect(await read.json()).toEqual({ contact: { name: 'Teste', phone: '+5511999999999' } })
    expect((await SELF.fetch('https://x.com/api/settings/test-contact', { method: 'DELETE', headers: AUTH })).status).toBe(200)
    const empty = await SELF.fetch('https://x.com/api/settings/test-contact', { headers: AUTH })
    expect(await empty.json()).toEqual({ contact: null })
  })

  it('token vem do secret e identificadores do D1 refletem mudanças imediatamente', async () => {
    await settingsDb(env.DB).set('whatsapp_phone_id', 'db-phone')
    const configuredEnv = { ...env, WHATSAPP_TOKEN: 'tok-test' }
    const creds = await getCredentials(configuredEnv)
    expect(creds?.phoneId).toBe('db-phone')
    expect(creds?.token).toBe('tok-test')
    await settingsDb(env.DB).set('whatsapp_phone_id', 'db-phone-novo')
    expect((await getCredentials(configuredEnv))?.phoneId).toBe('db-phone-novo')
  })
  it('produção bloqueia Phone ID ou WABA diferentes dos ativos esperados', async () => {
    await settingsDb(env.DB).set('whatsapp_phone_id', '99999')
    await settingsDb(env.DB).set('whatsapp_waba_id', '22222')
    const productionEnv = {
      ...env,
      ENVIRONMENT: 'production',
      META_EXPECTED_PHONE_ID: '11111',
      META_EXPECTED_WABA_ID: '22222',
    } as Env
    expect(await getCredentials(productionEnv)).toBeNull()
  })
})

describe('templates sync', () => {
  it('permite somente uma sincronização concorrente', async () => {
    const db = templatesDb(env.DB)
    const [a, b] = await Promise.all([
      db.tryAcquireSyncLock('lock-a'), db.tryAcquireSyncLock('lock-b'),
    ])
    expect([a, b].filter(Boolean)).toHaveLength(1)
    await db.releaseSyncLock(a ? 'lock-a' : 'lock-b')
  })
  it('sync busca da Meta, salva e lista', async () => {
    // brief não seta waba_id em lugar nenhum e o cache do teste anterior já guardou wabaId vazio;
    // sem isso o guard de wabaId do handler sempre retorna 400
    await settingsDb(env.DB).set('whatsapp_waba_id', 'db-waba')
    await templatesDb(env.DB).replaceFromMeta([
      { name: 'template_removido_na_meta', language: 'pt_BR', category: 'MARKETING', status: 'APPROVED', components: [] },
    ])
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
      if (String(url).includes('message_templates'))
        return new Response(JSON.stringify({ data: [
          { name: 'promo_julho', language: 'pt_BR', category: 'MARKETING', status: 'APPROVED', components: [] },
        ] }), { status: 200 })
      throw new Error(`fetch inesperado: ${url}`)
    }))
    const res = await SELF.fetch('https://x.com/api/templates/sync', { method: 'POST', headers: AUTH })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ synced: 1 })
    const list = await SELF.fetch('https://x.com/api/templates', { headers: AUTH })
    const { items } = (await list.json()) as { items: { name: string }[] }
    // Não usar items[0]: Task 10 (campaigns.test.ts) também grava na tabela
    // templates compartilhada e pode ordenar antes de 'promo_julho'.
    expect(items.map((i) => i.name)).toContain('promo_julho')
    expect(items.map((i) => i.name)).not.toContain('template_removido_na_meta')
  })
  it('falha fechada quando componentes persistidos estão corrompidos', async () => {
    const name = `corrompido_${crypto.randomUUID()}`
    const accountId = await activeAccountId()
    await env.DB.prepare(
      `INSERT INTO templates (account_id,name,language,category,status,components)
       VALUES (?1,?2,'pt_BR','MARKETING','APPROVED','{json-invalido')`
    ).bind(accountId, name).run()
    const template = await templatesDb(env.DB).get(name, 'pt_BR')
    expect(template?.components).toBeNull()
    expect(templateRequiresParameters(template?.components)).toBe(true)

    const res = await SELF.fetch('https://x.com/api/templates', { headers: AUTH })
    const body = await res.json() as { items: { name: string; requiresParameters: boolean; simpleSendSupported: boolean }[] }
    expect(body.items.find((item) => item.name === name)?.requiresParameters).toBe(true)
    expect(body.items.find((item) => item.name === name)?.simpleSendSupported).toBe(false)
  })
  it('expõe capacidade de envio por contrato, sem confundir categoria com suporte', async () => {
    const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 10)
    const simpleName = `simple_contract_${suffix}`
    const advancedName = `video_contract_${suffix}`
    const accountId = await activeAccountId()
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO templates (account_id,name,language,category,status,components)
         VALUES (?1,?2,'pt_BR','MARKETING','APPROVED',?3)`,
      ).bind(accountId, simpleName, JSON.stringify([{ type: 'BODY', text: 'Mensagem simples' }])),
      env.DB.prepare(
        `INSERT INTO templates (account_id,name,language,category,status,components)
         VALUES (?1,?2,'pt_BR','MARKETING','APPROVED',?3)`,
      ).bind(accountId, advancedName, JSON.stringify([
        { type: 'HEADER', format: 'VIDEO', example: { header_handle: ['meta-video'] } },
        { type: 'BODY', text: 'Mensagem com vídeo' },
      ])),
    ])
    const response = await SELF.fetch('https://x.com/api/templates', { headers: AUTH })
    const body = await response.json() as { items: Array<{
      name: string; simpleEditorSupported: boolean; simpleSendSupported: boolean
    }> }
    expect(body.items.find((item) => item.name === simpleName)).toMatchObject({
      simpleEditorSupported: true, simpleSendSupported: true,
    })
    expect(body.items.find((item) => item.name === advancedName)).toMatchObject({
      simpleEditorSupported: true, simpleSendSupported: false,
    })
  })
  it('preserva variantes com o mesmo nome e idiomas diferentes', async () => {
    const name = `multi_${crypto.randomUUID()}`
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO templates (name, language, meta_id, category, status, components)
         VALUES (?1, 'pt_BR', ?2, 'UTILITY', 'APPROVED', '[]')`
      ).bind(name, crypto.randomUUID()),
      env.DB.prepare(
        `INSERT INTO templates (name, language, meta_id, category, status, components)
         VALUES (?1, 'en_US', ?2, 'MARKETING', 'APPROVED', '[]')`
      ).bind(name, crypto.randomUUID()),
    ])
    const variants = await templatesDb(env.DB).listByName(name)
    expect(variants.map((variant) => variant.language)).toEqual(['en_US', 'pt_BR'])
    expect((await templatesDb(env.DB).get(name, 'pt_BR'))?.category).toBe('UTILITY')
    expect((await templatesDb(env.DB).get(name, 'en_US'))?.category).toBe('MARKETING')
  })
  it('isola templates de mesmo nome e idioma entre WABAs', async () => {
    const name = `isolado_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
    const store = templatesDb(env.DB)
    await store.replaceFromMeta([{
      id: crypto.randomUUID(), name, language: 'pt_BR', category: 'UTILITY',
      status: 'APPROVED', components: [{ type: 'BODY', text: 'Conta A' }],
    }], 'account_a')
    await store.replaceFromMeta([{
      id: crypto.randomUUID(), name, language: 'pt_BR', category: 'MARKETING',
      status: 'APPROVED', components: [{ type: 'BODY', text: 'Conta B' }],
    }], 'account_b')

    expect((await store.get(name, 'pt_BR', 'account_a'))?.category).toBe('UTILITY')
    expect((await store.get(name, 'pt_BR', 'account_b'))?.category).toBe('MARKETING')

    await store.replaceFromMeta([], 'account_a')
    expect(await store.get(name, 'pt_BR', 'account_a')).toBeNull()
    expect((await store.get(name, 'pt_BR', 'account_b'))?.category).toBe('MARKETING')
  })
  it('lista pela API somente os templates do canal selecionado', async () => {
    const suffix = Date.now().toString().slice(-8)
    const accountA = `template_api_a_${suffix}`
    const accountB = `template_api_b_${suffix}`
    const channelA = `template_channel_a_${suffix}`
    const channelB = `template_channel_b_${suffix}`
    const name = `template_compartilhado_${suffix}`
    await env.DB.batch([
      env.DB.prepare("INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name) VALUES(?1,?2,'meta_credentials')").bind(accountA, `91${suffix}`),
      env.DB.prepare("INSERT INTO whatsapp_accounts(id,waba_id,credential_vault_name) VALUES(?1,?2,'meta_credentials')").bind(accountB, `92${suffix}`),
      env.DB.prepare("INSERT INTO whatsapp_channels(id,account_id,phone_number_id,status) VALUES(?1,?2,?3,'active')").bind(channelA, accountA, `81${suffix}`),
      env.DB.prepare("INSERT INTO whatsapp_channels(id,account_id,phone_number_id,status) VALUES(?1,?2,?3,'active')").bind(channelB, accountB, `82${suffix}`),
    ])
    try {
      await templatesDb(env.DB).replaceFromMeta([{ name, language: 'pt_BR', category: 'UTILITY', status: 'APPROVED', components: [] }], accountA)
      await templatesDb(env.DB).replaceFromMeta([{ name, language: 'pt_BR', category: 'MARKETING', status: 'APPROVED', components: [] }], accountB)
      const response = await SELF.fetch(`https://x.com/api/templates?channelId=${channelB}`, { headers: AUTH })
      expect(response.status).toBe(200)
      const body = await response.json() as { items: Array<{ name: string; category: string; account_id: string }> }
      expect(body.items.filter((item) => item.name === name)).toEqual([
        expect.objectContaining({ account_id: accountB, category: 'MARKETING' }),
      ])
      const draftInput = {
        name: `${name}_draft`, language: 'pt_BR', category: 'UTILITY',
        components: [{ type: 'BODY', text: 'Mensagem da conta B' }],
      }
      const ambiguousDraft = await SELF.fetch('https://x.com/api/templates/drafts', {
        method: 'POST', headers: AUTH, body: JSON.stringify(draftInput),
      })
      expect(ambiguousDraft.status).toBe(409)
      expect(await ambiguousDraft.json()).toEqual({
        error: 'selecione o canal do WhatsApp para continuar',
        code: 'CHANNEL_REQUIRED',
      })
      const created = await SELF.fetch(`https://x.com/api/templates/drafts?channelId=${channelB}`, {
        method: 'POST', headers: AUTH, body: JSON.stringify(draftInput),
      })
      expect(created.status).toBe(201)
      const draft = await created.json() as { id: string; channel_id: string }
      expect(draft.channel_id).toBe(channelB)
      const accountAList = await SELF.fetch(`https://x.com/api/templates?channelId=${channelA}`, { headers: AUTH })
      expect((await accountAList.json() as { items: Array<{ name: string }> }).items.map((item) => item.name))
        .not.toContain(draftInput.name)
      const wrongChannel = await SELF.fetch(
        `https://x.com/api/templates/drafts/${draft.id}/submit?channelId=${channelA}`,
        { method: 'POST', headers: AUTH },
      )
      expect(wrongChannel.status).toBe(409)
      expect(await wrongChannel.json()).toEqual({ error: 'rascunho pertence a outro canal' })
      const fetchMock = vi.fn(async (url: string | URL) => {
        expect(String(url)).toContain(`/92${suffix}/message_templates`)
        return new Response(JSON.stringify({ id: `meta_${suffix}`, status: 'PENDING' }), { status: 200 })
      })
      vi.stubGlobal('fetch', fetchMock)
      const submitted = await SELF.fetch(
        `https://x.com/api/templates/drafts/${draft.id}/submit?channelId=${channelB}`,
        { method: 'POST', headers: AUTH },
      )
      expect(submitted.status).toBe(200)
      expect(fetchMock).toHaveBeenCalledOnce()
      expect((await templatesDb(env.DB).get(`${name}_draft`, 'pt_BR', accountB))?.status).toBe('PENDING')
    } finally {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM templates WHERE account_id IN (?1,?2)').bind(accountA, accountB),
        env.DB.prepare('DELETE FROM whatsapp_channels WHERE id IN (?1,?2)').bind(channelA, channelB),
        env.DB.prepare('DELETE FROM whatsapp_accounts WHERE id IN (?1,?2)').bind(accountA, accountB),
      ])
    }
  })
})

describe('rascunhos de template', () => {
  it('cria, edita, lista e exclui rascunho', async () => {
    const name = `lembrete_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
    const input = { name, language: 'pt_BR', category: 'UTILITY', components: [{ type: 'BODY', text: 'Olá {{1}}' }] }
    const createdResponse = await SELF.fetch('https://x.com/api/templates/drafts', { method: 'POST', headers: AUTH, body: JSON.stringify(input) })
    expect(createdResponse.status).toBe(201)
    const created = await createdResponse.json() as { id: string }
    const updated = await SELF.fetch(`https://x.com/api/templates/drafts/${created.id}`, { method: 'PATCH', headers: AUTH, body: JSON.stringify({ ...input, components: [{ type: 'BODY', text: 'Olá {{1}}, tudo bem?' }] }) })
    expect(updated.status).toBe(200)
    const list = await SELF.fetch('https://x.com/api/templates', { headers: AUTH })
    expect((await list.json() as { items: Array<{ name: string; source: string }> }).items).toEqual(expect.arrayContaining([expect.objectContaining({ name, source: 'draft' })]))
    expect((await SELF.fetch(`https://x.com/api/templates/drafts/${created.id}`, { method: 'DELETE', headers: AUTH })).status).toBe(200)
  })

  it('bloqueia no envio um rascunho que viola as regras de variáveis da Meta', async () => {
    const name = `invalido_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
    const input = {
      name,
      language: 'pt_BR',
      category: 'UTILITY',
      components: [{ type: 'BODY', text: '{{1}} oi?' }],
    }
    const createdResponse = await SELF.fetch('https://x.com/api/templates/drafts', {
      method: 'POST', headers: AUTH, body: JSON.stringify(input),
    })
    expect(createdResponse.status).toBe(201)
    const created = await createdResponse.json() as { id: string }

    const submit = await SELF.fetch(`https://x.com/api/templates/drafts/${created.id}/submit`, {
      method: 'POST', headers: AUTH,
    })
    expect(submit.status).toBe(400)
    expect(await submit.json()).toMatchObject({
      error: 'template fora das regras da Meta',
      issues: expect.arrayContaining([expect.objectContaining({ code: 'variable_at_edge' })]),
    })
  })

  it('clona template sincronizado como rascunho editável', async () => {
    const name = `origem_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
    await env.DB.prepare("INSERT INTO templates (account_id,name,language,category,status,components) VALUES (?1,?2,'pt_BR','MARKETING','APPROVED',?3)").bind(await activeAccountId(), name, JSON.stringify([{ type: 'BODY', text: 'Promoção' }])).run()
    const response = await SELF.fetch(`https://x.com/api/templates/${name}/clone`, { method: 'POST', headers: AUTH })
    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({ name: `${name}_copia`, status: 'DRAFT' })
  })

  it('resolve colisões com templates Meta e rascunhos ao clonar', async () => {
    const name = `origem_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
    const components = [{ type: 'BODY', text: 'Lembrete {{1}}' }]
    const accountId = await activeAccountId()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO templates (account_id,name,language,category,status,components) VALUES (?1,?2,'pt_BR','UTILITY','APPROVED',?3)")
        .bind(accountId, name, JSON.stringify(components)),
      env.DB.prepare("INSERT INTO templates (account_id,name,language,category,status,components) VALUES (?1,?2,'pt_BR','UTILITY','APPROVED',?3)")
        .bind(accountId, `${name}_copia`, JSON.stringify(components)),
    ])
    await templateDraftsDb(env.DB).create({
      channelId: (await getCredentials(env))?.channelId,
      name: `${name}_copia_2`, language: 'pt_BR', category: 'UTILITY', components,
    })
    const response = await SELF.fetch(`https://x.com/api/templates/${name}/clone`, {
      method: 'POST', headers: AUTH,
    })
    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({
      name: `${name}_copia_3`, language: 'pt_BR', category: 'UTILITY', components,
    })
  })

  it.each(['MARKETING', 'UTILITY'] as const)(
    'publica a matriz simples completa na categoria %s',
    async (category) => {
      const name = `autoqa_${category.toLowerCase()}_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`
      const components = [
        {
          type: 'BODY',
          text: 'Olá {{1}}, seu pedido está pronto.',
          example: { body_text: [['Cliente']] },
        },
        { type: 'FOOTER', text: 'Equipe SmartZap' },
        {
          type: 'BUTTONS',
          buttons: [
            { type: 'QUICK_REPLY', text: 'Confirmar' },
            { type: 'QUICK_REPLY', text: 'Cancelar' },
            { type: 'URL', text: 'Acompanhar', url: 'https://example.com/pedido' },
            {
              type: 'URL', text: 'Abrir pedido',
              url: 'https://example.com/pedido/{{1}}', example: ['pedido-123'],
            },
            { type: 'PHONE_NUMBER', text: 'Ligar', phone_number: '+5511999999999' },
          ],
        },
      ]
      const createdResponse = await SELF.fetch('https://x.com/api/templates/drafts', {
        method: 'POST', headers: AUTH,
        body: JSON.stringify({ name, language: 'pt_BR', category, components }),
      })
      expect(createdResponse.status).toBe(201)
      const created = await createdResponse.json() as { id: string }
      await settingsDb(env.DB).set('whatsapp_waba_id', 'db-waba')
      const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
        expect(JSON.parse(String(init?.body))).toEqual({
          name, language: 'pt_BR', category, components,
        })
        return new Response(JSON.stringify({ id: `meta-${category}`, status: 'PENDING', category }), { status: 200 })
      })
      vi.stubGlobal('fetch', fetchMock)

      const submit = await SELF.fetch(`https://x.com/api/templates/drafts/${created.id}/submit`, {
        method: 'POST', headers: AUTH,
      })
      expect(submit.status).toBe(200)
      expect(await submit.json()).toMatchObject({ ok: true, result: { status: 'PENDING', category } })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(await templateDraftsDb(env.DB).get(created.id)).toBeNull()
      expect(await templatesDb(env.DB).get(name, 'pt_BR')).toMatchObject({
        name,
        language: 'pt_BR',
        meta_id: `meta-${category}`,
        category,
        status: 'PENDING',
        components,
      })
    },
  )

  it('recusa criar, publicar ou clonar Autenticação pelo editor simples', async () => {
    const name = `auth_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
    const input = {
      name,
      language: 'pt_BR',
      category: 'AUTHENTICATION',
      components: [{ type: 'BODY', add_security_recommendation: true }],
    }
    const create = await SELF.fetch('https://x.com/api/templates/drafts', {
      method: 'POST', headers: AUTH, body: JSON.stringify(input),
    })
    expect(create.status).toBe(409)
    expect(await create.json()).toMatchObject({ code: 'AUTHENTICATION_TEMPLATE_UNSUPPORTED' })

    const legacy = await templateDraftsDb(env.DB).create(input)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const submit = await SELF.fetch(`https://x.com/api/templates/drafts/${legacy!.id}/submit`, {
      method: 'POST', headers: AUTH,
    })
    expect(submit.status).toBe(409)
    expect(await submit.json()).toMatchObject({ code: 'AUTHENTICATION_TEMPLATE_UNSUPPORTED' })
    expect(fetchMock).not.toHaveBeenCalled()

    await env.DB.prepare(
      `INSERT INTO templates (account_id,name,language,category,status,components)
       VALUES (?1,?2,'pt_BR','AUTHENTICATION','APPROVED',?3)`,
    ).bind(await activeAccountId(), name, JSON.stringify(input.components)).run()
    const clone = await SELF.fetch(`https://x.com/api/templates/${name}/clone`, {
      method: 'POST', headers: AUTH,
    })
    expect(clone.status).toBe(409)
    expect(await clone.json()).toMatchObject({ code: 'AUTHENTICATION_TEMPLATE_UNSUPPORTED' })
    await templateDraftsDb(env.DB).delete(legacy!.id)
  })
})

describe('settings API', () => {
  it('sincroniza templates automaticamente ao salvar Phone ID e WABA', async () => {
    await env.DB.prepare('DELETE FROM whatsapp_channels').run()
    await templatesDb(env.DB).replaceFromMeta([
      { name: 'template_antigo_config', language: 'pt_BR', category: 'UTILITY', status: 'APPROVED', components: [] },
    ], 'waba_22222')
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
      if (String(url).includes('message_templates')) {
        return new Response(JSON.stringify({ data: [
          { name: 'template_apos_config', language: 'pt_BR', category: 'MARKETING', status: 'APPROVED', components: [] },
        ] }), { status: 200 })
      }
      throw new Error(`fetch inesperado: ${url}`)
    }))
    const response = await SELF.fetch('https://x.com/api/settings', {
      method: 'PUT', headers: AUTH,
      body: JSON.stringify({ whatsapp_phone_id: '11111', whatsapp_waba_id: '22222' }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ok: true,
      templateSync: { status: 'synced', synced: 1 },
    })
    const names = (await templatesDb(env.DB).list()).map((item) => item.name)
    expect(names).toContain('template_apos_config')
    expect(names).not.toContain('template_antigo_config')
  })

  it('preserva a cópia local se a sincronização automática falhar', async () => {
    await env.DB.prepare('DELETE FROM whatsapp_channels').run()
    await templatesDb(env.DB).replaceFromMeta([
      { name: 'template_preservado', language: 'pt_BR', category: 'UTILITY', status: 'APPROVED', components: [] },
    ])
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: {
      code: 190, message: 'Token inválido',
    } }), { status: 401 })) )
    const response = await SELF.fetch('https://x.com/api/settings', {
      method: 'PUT', headers: AUTH,
      body: JSON.stringify({ whatsapp_phone_id: '11111', whatsapp_waba_id: '22222' }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      ok: true,
      templateSync: { status: 'failed', detail: expect.stringContaining('Token inválido') },
    })
    expect((await templatesDb(env.DB).list()).map((item) => item.name)).toContain('template_preservado')
  })

  it('PUT valida throttle_mps, rejeita token no D1 e GET não vaza segredo', async () => {
    const bad = await SELF.fetch('https://x.com/api/settings', {
      method: 'PUT', headers: AUTH, body: JSON.stringify({ throttle_mps: 'abc' }),
    })
    expect(bad.status).toBe(400)
    const tokenInDb = await SELF.fetch('https://x.com/api/settings', {
      method: 'PUT', headers: AUTH,
      body: JSON.stringify({ whatsapp_token: 'tok-secreto' }),
    })
    expect(tokenInDb.status).toBe(400)
    const ok = await SELF.fetch('https://x.com/api/settings', {
      method: 'PUT', headers: AUTH, body: JSON.stringify({ throttle_mps: '40' }),
    })
    expect(ok.status).toBe(200)
    const res = await SELF.fetch('https://x.com/api/settings', { headers: AUTH })
    const raw = await res.text()
    expect(raw).not.toContain('tok-secreto') // nem valor nem prefixo
    const body = JSON.parse(raw) as { whatsapp_token: { configured: boolean }; throttle_mps: string | null }
    expect(body.whatsapp_token).toEqual({ configured: true })
    expect(body.throttle_mps).toBe('40')
  })
  it('health não inventa conexão e reporta os pré-requisitos', async () => {
    await settingsDb(env.DB).set('whatsapp_phone_id', '11111')
    await settingsDb(env.DB).set('whatsapp_waba_id', '22222')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: {
      code: 190, message: 'Invalid OAuth access token',
      error_data: { details: 'Token expired' }, fbtrace_id: 'TRACE_HEALTH',
    } }), { status: 401 })))
    const res = await SELF.fetch('https://x.com/api/settings/health', { headers: AUTH })
    expect(res.status).toBe(200)
    const body = await res.json() as {
      databaseOk: boolean; webhookConfigured: boolean; webhookSecretsConfigured: boolean
      turnstileConfigured: boolean; turnstileEnabled: boolean
      metaConfigured: boolean; metaLive: boolean; readyForPilot: boolean
      meta: {
        code: number; fbtraceId: string
        verificationStatus: string; retryable: boolean
        tokenValid: boolean | null; tokenRequiredScopesPresent: boolean | null
        appWebhookMissingFields: string[] | null
      }
      knowledge: { total: number; ready: number; indexing: number; failed: number; searchConfigured: boolean }
      agents: { total: number; active: number; globalEnabled: boolean }
    }
    expect(body.databaseOk).toBe(true)
    expect(body.webhookSecretsConfigured).toBe(true)
    expect(body.webhookConfigured).toBe(false)
    expect(body.turnstileEnabled).toBe(false)
    expect(body.turnstileConfigured).toBe(true)
    expect(body.metaConfigured).toBe(true)
    expect(body.metaLive).toBe(false)
    expect(body.readyForPilot).toBe(false)
    expect(body.meta).toMatchObject({
      code: 190,
      fbtraceId: 'TRACE_HEALTH',
      verificationStatus: 'credential_invalid',
      retryable: false,
      tokenValid: false,
      tokenRequiredScopesPresent: null,
      appWebhookMissingFields: null,
    })
    expect(body.knowledge).toEqual({
      total: 0,
      ready: 0,
      indexing: 0,
      failed: 0,
      searchConfigured: false,
      searchReady: false,
      instanceId: 'smartzap-knowledge-v2',
      embeddingModel: '@cf/baai/bge-m3',
      actualEmbeddingModel: null,
      status: null,
      lastUpdatedAt: null,
    })
    expect(body.agents).toEqual(expect.objectContaining({ total: 1, active: 1, globalEnabled: true }))
  })
  it('health trata limite temporário da Meta como desconhecido e mantém o piloto bloqueado', async () => {
    await settingsDb(env.DB).set('whatsapp_phone_id', '11111')
    await settingsDb(env.DB).set('whatsapp_waba_id', '22222')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: {
      code: 4,
      message: '(#4) Application request limit reached',
      fbtrace_id: 'TRACE_RATE_LIMIT',
    } }), { status: 400 })))
    const res = await SELF.fetch('https://x.com/api/settings/health', { headers: AUTH })
    expect(res.status).toBe(200)
    const body = await res.json() as {
      metaLive: boolean; webhookConfigured: boolean; readyForPilot: boolean
      meta: {
        verificationStatus: string; retryable: boolean; code: number; httpStatus: number
        tokenValid: boolean | null; tokenRequiredScopesPresent: boolean | null
        tokenAppMatches: boolean | null; appWebhookRequiredFieldsPresent: boolean | null
        appWebhookMissingFields: string[] | null
      }
    }
    expect(body.metaLive).toBe(false)
    expect(body.webhookConfigured).toBe(false)
    expect(body.readyForPilot).toBe(false)
    expect(body.meta).toMatchObject({
      verificationStatus: 'unavailable',
      retryable: true,
      code: 4,
      httpStatus: 400,
      tokenValid: null,
      tokenRequiredScopesPresent: null,
      tokenAppMatches: null,
      appWebhookRequiredFieldsPresent: null,
      appWebhookMissingFields: null,
    })
  })

  it('health continua íntegra quando a migração deixa a seleção de IA aguardando homologação', async () => {
    const modelKey = 'openai:openai/gpt-5.6-sol'
    const original = await env.DB.prepare(
      `SELECT status, contract_fingerprint, corpus_fingerprint, prompt_fingerprint
       FROM ai_model_catalog WHERE model_key=?1`,
    ).bind(modelKey).first<{
      status: string
      contract_fingerprint: string | null
      corpus_fingerprint: string | null
      prompt_fingerprint: string | null
    }>()
    expect(original).toBeTruthy()
    try {
      await env.DB.prepare(
        `UPDATE ai_model_catalog
         SET status='candidate', contract_fingerprint=NULL,
             corpus_fingerprint=NULL, prompt_fingerprint=NULL
         WHERE model_key=?1`,
      ).bind(modelKey).run()

      const res = await SELF.fetch('https://x.com/api/settings/health', { headers: AUTH })
      expect(res.status).toBe(200)
      const body = await res.json() as {
        ai: {
          enabled: boolean
          configured: boolean
          ready: boolean
          model: string | null
          status: string
          reason: string | null
        }
        knowledge: { searchConfigured: boolean }
      }
      expect(body.ai).toEqual({
        enabled: false,
        configured: false,
        ready: false,
        model: null,
        status: 'disabled',
        reason: 'primary_unavailable',
      })
      expect(body.knowledge).toEqual(expect.objectContaining({
        searchConfigured: false,
      }))
    } finally {
      await env.DB.prepare(
        `UPDATE ai_model_catalog
         SET status=?2, contract_fingerprint=?3,
             corpus_fingerprint=?4, prompt_fingerprint=?5
         WHERE model_key=?1`,
      ).bind(
        modelKey,
        original!.status,
        original!.contract_fingerprint,
        original!.corpus_fingerprint,
        original!.prompt_fingerprint,
      ).run()
    }
  })
})

describe('elegibilidade de template estático', () => {
  it('aceita body estático e header de texto sem variáveis', () => {
    expect(templateRequiresParameters([
      { type: 'HEADER', format: 'TEXT', text: 'Aviso' },
      { type: 'BODY', text: 'Olha isso' },
    ])).toBe(false)
  })

  it.each(['VIDEO', 'DOCUMENT', 'IMAGE', 'GIF', 'LOCATION'])(
    'bloqueia header %s mesmo sem placeholder', (format) => {
      expect(templateRequiresParameters([{ type: 'HEADER', format }])).toBe(true)
    },
  )

  it('bloqueia placeholder e botões que precisam de payload dinâmico', () => {
    expect(templateRequiresParameters([{ type: 'BODY', text: 'Olá {{1}}' }])).toBe(true)
    expect(templateRequiresParameters([
      { type: 'BUTTONS', buttons: [{ type: 'COPY_CODE', text: 'Copiar' }] },
    ])).toBe(true)
  })
})
