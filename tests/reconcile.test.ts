import { env, SELF } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { reconcileCampaignCounter, reconcileCampaignCounters } from '../src/cron/reconcile'
import { campaignsDb } from '../src/db/campaigns'

// migrations aplicadas automaticamente via setupFiles (tests/apply-migrations.ts)

describe('reconcile', () => {
  it('corrige contador divergente a partir do COUNT real', async () => {
    const cdb = campaignsDb(env.DB)
    const c = await cdb.create({ name: 'R', template_name: 'promo_teste' })
    await cdb.setStatus(c.id, 'sending')
    await env.DB.prepare(
      `INSERT INTO campaign_contacts (campaign_id, contact_id, phone, status, message_id)
       VALUES (?1, 'x1', '+5511999990301', 'delivered', 'wamid.r1')`
    ).bind(c.id).run()
    // contador denormalizado errado de propósito (0)
    const fixed = await reconcileCampaignCounters(env.DB)
    expect(fixed).toBeGreaterThanOrEqual(1)
    expect((await cdb.get(c.id))!.delivered).toBe(1)
  })

  it('é idempotente — segunda chamada não corrige nada', async () => {
    const cdb = campaignsDb(env.DB)
    const c = await cdb.create({ name: 'R2', template_name: 'promo_teste' })
    await cdb.setStatus(c.id, 'sending')
    await env.DB.prepare(
      `INSERT INTO campaign_contacts (campaign_id, contact_id, phone, status, message_id)
       VALUES (?1, 'x2', '+5511999990302', 'delivered', 'wamid.r2')`
    ).bind(c.id).run()
    await reconcileCampaignCounters(env.DB) // primeira passada corrige o drift
    const second = await reconcileCampaignCounters(env.DB)
    expect(second).toBe(0) // nada mais divergente: reconcile é idempotente
  })

  it('reconcilia uma campanha específica antes do fechamento do Workflow', async () => {
    const cdb = campaignsDb(env.DB)
    const c = await cdb.create({ name: 'R específica', template_name: 'promo_teste' })
    await env.DB.prepare(
      `INSERT INTO campaign_contacts (campaign_id, contact_id, phone, status, message_id)
       VALUES (?1, ?2, '+5511999990399', 'sent', ?3)`
    ).bind(c.id, crypto.randomUUID(), `wamid.${crypto.randomUUID()}`).run()
    expect(await reconcileCampaignCounter(env.DB, c.id)).toBe(true)
    expect((await cdb.get(c.id))?.sent).toBe(1)
    expect(await reconcileCampaignCounter(env.DB, c.id)).toBe(false)
  })

  it('não toca campanha concluída há mais de 1 dia', async () => {
    const cdb = campaignsDb(env.DB)
    const c = await cdb.create({ name: 'R3', template_name: 'promo_teste' })
    await env.DB.prepare(
      `INSERT INTO campaign_contacts (campaign_id, contact_id, phone, status, message_id)
       VALUES (?1, 'x3', '+5511999990303', 'delivered', 'wamid.r3')`
    ).bind(c.id).run()
    // concluída há 2 dias, com contador divergente de propósito — fora da janela do cron
    await env.DB.prepare(
      `UPDATE campaigns SET status = 'completed',
         completed_at = datetime('now', '-2 days'), delivered = 99 WHERE id = ?1`
    ).bind(c.id).run()
    await reconcileCampaignCounters(env.DB)
    expect((await cdb.get(c.id))!.delivered).toBe(99) // intocada: fora da janela de 1 dia
  })
})

describe('dashboard', () => {
  it('retorna agregados', async () => {
    const res = await SELF.fetch('https://x.com/api/dashboard', { headers: { 'x-api-key': 'dev-api-key' } })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { sent30d: number; recentCampaigns: unknown[] }
    expect(typeof data.sent30d).toBe('number')
    expect(Array.isArray(data.recentCampaigns)).toBe(true)
  })

  it('isola todos os agregados do dashboard pelo canal selecionado', async () => {
    const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 10)
    const accountId = `account_dashboard_${suffix}`
    const selectedChannelId = `channel_dashboard_${suffix}`
    const otherChannelId = `channel_dashboard_other_${suffix}`
    await env.DB.batch([
      env.DB.prepare('INSERT INTO whatsapp_accounts(id,waba_id) VALUES(?1,?2)')
        .bind(accountId, `75${Date.now().toString().slice(-8)}`),
      env.DB.prepare("INSERT INTO whatsapp_channels(id,account_id,phone_number_id,status) VALUES(?1,?2,?3,'active')")
        .bind(selectedChannelId, accountId, `76${Date.now().toString().slice(-8)}`),
      env.DB.prepare("INSERT INTO whatsapp_channels(id,account_id,phone_number_id,status) VALUES(?1,?2,?3,'active')")
        .bind(otherChannelId, accountId, `77${Date.now().toString().slice(-8)}`),
    ])
    const selected = await campaignsDb(env.DB).create({
      name: `Dashboard canal ${suffix}`, template_name: 'promo_teste', channel_id: selectedChannelId,
    })
    const other = await campaignsDb(env.DB).create({
      name: `Dashboard outro ${suffix}`, template_name: 'promo_teste', channel_id: otherChannelId,
    })
    try {
      await env.DB.prepare("UPDATE campaigns SET sent=10,delivered=8,read=6,failed=1,status='sending' WHERE id=?1")
        .bind(selected.id).run()
      await env.DB.prepare("UPDATE campaigns SET sent=900,delivered=700,read=500,failed=20,status='sending' WHERE id=?1")
        .bind(other.id).run()
      await env.DB.prepare(
        `INSERT INTO campaign_contacts(campaign_id,contact_id,phone,status,error_code,error_detail)
         VALUES(?1,?2,'+5511999990001','failed','SELECTED_FAILURE','Falha do canal selecionado')`,
      ).bind(selected.id, `selected-contact-${suffix}`).run()
      await env.DB.prepare(
        `INSERT INTO campaign_contacts(campaign_id,contact_id,phone,status,error_code,error_detail)
         VALUES(?1,?2,'+5511999990002','failed','OTHER_FAILURE','Falha de outro canal')`,
      ).bind(other.id, `other-contact-${suffix}`).run()

      const res = await SELF.fetch(
        `https://x.com/api/dashboard?channelId=${encodeURIComponent(selectedChannelId)}`,
        { headers: { 'x-api-key': 'dev-api-key' } },
      )
      expect(res.status).toBe(200)
      const data = await res.json() as {
        channelId: string; sent30d: number; failed30d: number; activeCampaigns: number;
        latestFailure: { campaign_id: string; error_code: string } | null;
        recentCampaigns: Array<{ id: string }>;
        volume: Array<{ sent: number; delivered: number }>;
      }
      expect(data.channelId).toBe(selectedChannelId)
      expect(data.sent30d).toBe(10)
      expect(data.failed30d).toBe(1)
      expect(data.activeCampaigns).toBe(1)
      expect(data.latestFailure).toMatchObject({ campaign_id: selected.id, error_code: 'SELECTED_FAILURE' })
      expect(data.recentCampaigns.map((campaign) => campaign.id)).toEqual([selected.id])
      expect(data.volume.reduce((sum, point) => sum + Number(point.sent), 0)).toBe(10)
    } finally {
      await env.DB.prepare('DELETE FROM campaigns WHERE id IN (?1,?2)').bind(selected.id, other.id).run()
      await env.DB.prepare('DELETE FROM whatsapp_channels WHERE id IN (?1,?2)').bind(selectedChannelId, otherChannelId).run()
      await env.DB.prepare('DELETE FROM whatsapp_accounts WHERE id=?1').bind(accountId).run()
    }
  })

  it('identifica a campanha e o motivo da falha mais recente', async () => {
    const c = await campaignsDb(env.DB).create({ name: 'Campanha com falha', template_name: 'promo_teste' })
    await env.DB.prepare(
      `INSERT INTO campaign_contacts (campaign_id, contact_id, phone, status, error_code, error_detail)
       VALUES (?1, 'dashboard-failure-contact', '+5511999990000', 'failed', 'META_RECIPIENT_BLOCKED', 'O destinatário bloqueou mensagens desta empresa.')`,
    ).bind(c.id).run()
    await env.DB.prepare('UPDATE campaigns SET failed = 1 WHERE id = ?1').bind(c.id).run()

    const res = await SELF.fetch('https://x.com/api/dashboard', { headers: { 'x-api-key': 'dev-api-key' } })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { latestFailure: { campaign_id: string; campaign_name: string; error_code: string; error_detail: string } | null }
    expect(data.latestFailure).toMatchObject({
      campaign_id: c.id,
      campaign_name: 'Campanha com falha',
      error_code: 'META_RECIPIENT_BLOCKED',
      error_detail: 'O destinatário bloqueou mensagens desta empresa.',
    })
  })

  it('retorna performance mesmo quando a campanha não possui colunas legadas', async () => {
    const res = await SELF.fetch('https://x.com/api/dashboard/performance?rangeDays=30', {
      headers: { 'x-api-key': 'dev-api-key' },
    })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { totals: { runs: number }; runs: unknown[] }
    expect(typeof data.totals.runs).toBe('number')
    expect(Array.isArray(data.runs)).toBe(true)
  })

  it('restringe a performance ao canal selecionado', async () => {
    const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 10)
    const accountId = `account_performance_${suffix}`
    const channelId = `channel_performance_${suffix}`
    await env.DB.batch([
      env.DB.prepare('INSERT INTO whatsapp_accounts(id,waba_id) VALUES(?1,?2)')
        .bind(accountId, `73${Date.now().toString().slice(-8)}`),
      env.DB.prepare("INSERT INTO whatsapp_channels(id,account_id,phone_number_id,status) VALUES(?1,?2,?3,'active')")
        .bind(channelId, accountId, `74${Date.now().toString().slice(-8)}`),
    ])
    const selected = await campaignsDb(env.DB).create({
      name: `Performance canal ${suffix}`, template_name: 'promo_teste', channel_id: channelId,
    })
    const other = await campaignsDb(env.DB).create({
      name: `Performance outro ${suffix}`, template_name: 'promo_teste',
    })
    try {
      const res = await SELF.fetch(
        `https://x.com/api/dashboard/performance?rangeDays=30&channelId=${encodeURIComponent(channelId)}`,
        { headers: { 'x-api-key': 'dev-api-key' } },
      )
      expect(res.status).toBe(200)
      const data = await res.json() as { channelId: string; totals: { runs: number }; runs: Array<{ campaign_id: string }> }
      expect(data.channelId).toBe(channelId)
      expect(data.totals.runs).toBe(1)
      expect(data.runs.map((run) => run.campaign_id)).toEqual([selected.id])
      expect(data.runs.some((run) => run.campaign_id === other.id)).toBe(false)
    } finally {
      await env.DB.prepare('DELETE FROM campaigns WHERE id IN (?1,?2)').bind(selected.id, other.id).run()
      await env.DB.prepare('DELETE FROM whatsapp_channels WHERE id=?1').bind(channelId).run()
      await env.DB.prepare('DELETE FROM whatsapp_accounts WHERE id=?1').bind(accountId).run()
    }
  })
})
