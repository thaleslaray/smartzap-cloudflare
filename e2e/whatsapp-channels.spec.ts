import { expect, test } from '@playwright/test'

test('Configurações gerencia canais sem revelar credenciais', async ({ page }) => {
  let status = 'active'
  let displayName = 'Atendimento'
  await page.route('**/api/whatsapp-channels**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname.endsWith('/embedded-signup/config')) {
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({
        enabled: false, reason: 'cadastre o aplicativo Meta desta instalacao',
      }) })
      return
    }
    if (url.pathname.endsWith('/test')) {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true, error: null,
          health: { phoneStatus: 'CONNECTED', qualityRating: 'GREEN' },
        }),
      })
      return
    }
    if (url.pathname.endsWith('/manual-token') && request.method() === 'PUT') {
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ channel: { id: 'phone_11111' } }) })
      return
    }
    if (request.method() === 'PATCH') {
      const body = request.postDataJSON() as { status?: string; displayName?: string }
      status = String(body.status ?? status)
      displayName = String(body.displayName ?? displayName)
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ channel: { id: 'phone_11111', status, displayName } }) })
      return
    }
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ channels: [
        {
          id: 'phone_11111', accountId: 'waba_22222', wabaId: '22222',
          phoneNumberId: '11111', displayPhoneNumber: '+55 11 4000-0000',
          displayName, connectionMode: 'cloud_api_exclusive',
          isDefault: true, status, authorizationStatus: 'active', tokenExpiresAt: null,
          credentialsConfigured: true, billingTimezone: null,
          qualityRating: 'GREEN', messagingLimit: 'TIER_100K', throughput: 80,
          callbackVerifiedAt: '2026-09-18 22:00:00', subscriptionStatus: 'subscribed',
          historySyncStatus: 'not_applicable', contactSyncStatus: 'not_applicable', lastError: null,
        },
        {
          id: 'phone_33333', accountId: 'waba_44444', wabaId: '44444',
          phoneNumberId: '33333', displayPhoneNumber: '+55 21 4000-3333',
          displayName: 'Coexistência Rio', connectionMode: 'coexistence',
          isDefault: false, status: 'disconnected', authorizationStatus: 'active', tokenExpiresAt: null,
          credentialsConfigured: false, billingTimezone: 'America/Sao_Paulo',
          qualityRating: null, messagingLimit: null, throughput: null,
          callbackVerifiedAt: null, subscriptionStatus: 'unknown',
          historySyncStatus: 'failed', contactSyncStatus: 'complete', lastError: 'Compartilhamento recusado',
        },
      ] }),
    })
  })
  await page.route('**/api/pricing/channels/status', async (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ items: [
      {
        channelId: 'phone_11111', available: false, billingTimezone: null,
        reason: 'Confirme o fuso de cobranca da WABA para consultar o periodo mensal correto.',
      },
      {
        channelId: 'phone_33333', available: true, billingTimezone: 'America/Sao_Paulo',
        effective: false, month: '2026-09', servicePricingModel: 'per_message',
      },
    ] }),
  }))

  await page.goto('/login')
  await page.getByLabel('Senha mestra').fill('dev')
  await Promise.all([
    page.waitForURL((url) => !url.pathname.includes('/login')),
    page.getByRole('button', { name: 'Entrar' }).click(),
  ])
  await page.goto('/settings')

  await expect(page.getByText('Operação dos envios', { exact: true })).toBeVisible()
  await expect(page.getByText(/Números, WABAs e credenciais são administrados exclusivamente em Canais WhatsApp/)).toBeVisible()
  await expect(page.getByLabel('Identificação do número de telefone (Phone Number ID)')).toHaveCount(0)
  await expect(page.getByLabel('Token de acesso')).toHaveCount(0)
  await expect(page.getByText('Atendimento', { exact: true })).toBeVisible()
  await expect(page.getByText('Credencial protegida no cofre')).toBeVisible()
  await expect(page.getByText(/Qualidade: GREEN · Limite: TIER_100K · Throughput: até 80 msg\/s/)).toBeVisible()
  await expect(page.getByText(/Webhook: inscrito · callback verificado/)).toBeVisible()
  await page.getByLabel('Buscar número ou nome').fill('33333')
  await expect(page.getByText('Coexistência Rio', { exact: true })).toBeVisible()
  await expect(page.getByText(/Se ele for recusado, mensagens novas continuam funcionando e seguem a cobrança normal da Meta/)).toBeVisible()
  await expect(page.getByText('Atendimento', { exact: true })).toBeHidden()
  await page.getByLabel('Buscar número ou nome').fill('')
  await page.getByLabel('Filtrar por modo').selectOption('cloud_api_exclusive')
  await expect(page.getByText('Atendimento', { exact: true })).toBeVisible()
  await expect(page.getByText('Coexistência Rio', { exact: true })).toBeHidden()
  await page.getByLabel('Filtrar por modo').selectOption('all')
  const disconnected = page.getByLabel('Coexistência Rio', { exact: true })
  await expect(disconnected.getByRole('button', { name: 'Retomar' })).toHaveCount(0)
  await expect(disconnected.getByRole('button', { name: 'Reconectar' })).toBeDisabled()
  const primary = page.getByLabel('Atendimento', { exact: true })
  await primary.getByRole('button', { name: 'Editar' }).click()
  const editDialog = page.getByRole('dialog', { name: 'Editar canal WhatsApp' })
  await editDialog.getByLabel('Nome do canal').fill('Comercial')
  await expect(editDialog.getByText(/Para alterá-lo, use o seletor do canal/)).toBeVisible()
  await expect(editDialog.getByLabel('Modo de conexão')).toHaveCount(0)
  await editDialog.getByRole('button', { name: 'Salvar alterações' }).click()
  await expect(page.getByText('Comercial', { exact: true })).toBeVisible()
  const commercial = page.getByLabel('Comercial', { exact: true })
  await expect(commercial.getByRole('button', { name: 'Reconectar' })).toBeDisabled()
  await commercial.getByRole('button', { name: 'Testar', exact: true }).click()
  await expect(page.getByText(/Conexão válida · CONNECTED · qualidade GREEN/)).toBeVisible()
  await commercial.getByRole('button', { name: 'Renovar token' }).click()
  const renewDialog = page.getByRole('dialog', { name: 'Renovar token da Cloud API' })
  await expect(renewDialog.getByText(/preserva Phone ID e Verify Token/)).toBeVisible()
  await renewDialog.getByLabel('Novo token de acesso').fill('EA-token-renovado-com-seguranca')
  await renewDialog.getByRole('button', { name: 'Validar e renovar' }).click()
  await expect(page.getByText(/Token renovado, identidade preservada e callbacks conferidos/)).toBeVisible()
  await commercial.getByRole('button', { name: 'Pausar' }).click()
  await expect(commercial.getByRole('button', { name: 'Retomar' })).toBeVisible()

  await page.getByRole('button', { name: 'Adicionar manualmente' }).click()
  const dialog = page.getByRole('dialog', { name: 'Adicionar canal WhatsApp' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText(/Cadastro manual: Cloud API exclusiva/)).toBeVisible()
  await expect(dialog.getByText(/use Conectar com a Meta no modo Coexistência/)).toBeVisible()
  await expect(dialog.getByLabel('Token de acesso')).toHaveAttribute('type', 'password')
  await expect(dialog.getByLabel('App Secret')).toHaveAttribute('type', 'password')
  await expect(dialog.getByLabel('Verify Token')).toHaveAttribute('type', 'password')
})

test('reconecta somente o canal escolhido pelo Embedded Signup', async ({ page }) => {
  const completions: Array<Record<string, unknown>> = []
  await page.addInitScript(() => {
    window.FB = {
      init: () => undefined,
      login: (callback) => {
        window.setTimeout(() => {
          window.dispatchEvent(new MessageEvent('message', {
            origin: 'https://www.facebook.com',
            data: {
              type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
              data: { waba_id: '44444', phone_number_id: '33333' },
            },
          }))
          callback({ authResponse: { code: 'authorization-code-for-channel-33333' } })
        }, 0)
      },
    }
  })
  await page.route('**/api/whatsapp-channels**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname.endsWith('/embedded-signup/config')) {
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({
        enabled: true, appId: '2879339115760294', configId: '987654321', graphVersion: 'v26.0', reason: null,
      }) })
      return
    }
    if (url.pathname.endsWith('/embedded-signup/complete') && request.method() === 'POST') {
      completions.push(request.postDataJSON() as Record<string, unknown>)
      await route.fulfill({ contentType: 'application/json', status: 201, body: JSON.stringify({ channels: [{
        id: 'phone_33333', accountId: 'waba_44444', wabaId: '44444', phoneNumberId: '33333',
        displayPhoneNumber: '+55 21 4000-3333', displayName: 'Coexistência Rio',
        connectionMode: 'coexistence', isDefault: false, status: 'active', credentialsConfigured: true,
        billingTimezone: 'America/Sao_Paulo', qualityRating: 'GREEN', messagingLimit: 'TIER_10K',
        throughput: 20, callbackVerifiedAt: '2026-09-19 01:00:00', subscriptionStatus: 'subscribed',
        historySyncStatus: 'pending', contactSyncStatus: 'pending', lastError: null,
      }] }) })
      return
    }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ channels: [{
      id: 'phone_33333', accountId: 'waba_44444', wabaId: '44444', phoneNumberId: '33333',
      displayPhoneNumber: '+55 21 4000-3333', displayName: 'Coexistência Rio',
      connectionMode: 'coexistence', isDefault: true, status: 'disconnected', credentialsConfigured: true,
      billingTimezone: 'America/Sao_Paulo', qualityRating: null, messagingLimit: null, throughput: null,
      callbackVerifiedAt: null, subscriptionStatus: 'unknown', historySyncStatus: 'failed',
      contactSyncStatus: 'complete', lastError: 'Compartilhamento recusado',
    }] }) })
  })
  await page.route('**/api/pricing/channels/status', async (route) => route.fulfill({
    contentType: 'application/json', body: JSON.stringify({ items: [] }),
  }))

  await page.goto('/login')
  await page.getByLabel('Senha mestra').fill('dev')
  await Promise.all([
    page.waitForURL((url) => !url.pathname.includes('/login')),
    page.getByRole('button', { name: 'Entrar' }).click(),
  ])
  await page.goto('/settings')
  const channel = page.getByLabel('Coexistência Rio', { exact: true })
  await expect(channel.getByRole('button', { name: 'Reconectar' })).toBeEnabled()
  await channel.getByRole('button', { name: 'Reconectar' }).click()
  await expect.poll(() => completions).toHaveLength(1)
  expect(completions[0]).toMatchObject({
    wabaId: '44444', phoneNumberId: '33333', reconnectChannelId: 'phone_33333',
    connectionMode: 'coexistence',
  })
  await expect(page.getByText('1 canal(is) conectado(s) pela Meta.')).toBeVisible()
})
