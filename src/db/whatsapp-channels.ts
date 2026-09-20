import { settingsDb } from './settings'

export type WhatsAppConnectionMode = 'cloud_api_exclusive' | 'coexistence'

export type WhatsAppChannel = {
  id: string
  accountId: string
  wabaId: string
  businessPortfolioId: string | null
  credentialVaultName: string
  billingTimezone: string | null
  tokenExpiresAt: string | null
  authorizationStatus: 'pending' | 'active' | 'expired' | 'revoked' | 'error'
  phoneNumberId: string
  displayPhoneNumber: string | null
  displayName: string | null
  connectionMode: WhatsAppConnectionMode
  isDefault: boolean
  status: string
  historySyncStatus: 'not_applicable' | 'pending' | 'syncing' | 'complete' | 'failed'
  contactSyncStatus: 'not_applicable' | 'pending' | 'syncing' | 'complete' | 'failed'
  lastError: string | null
  qualityRating: string | null
  messagingLimit: string | null
  throughput: number | null
  callbackUrl: string | null
  callbackVerifiedAt: string | null
  subscriptionStatus: string
  credentialsConfigured?: boolean
}

export type CreateWhatsAppChannelInput = {
  wabaId: string
  businessPortfolioId?: string | null
  phoneNumberId: string
  credentialVaultName: string
  displayPhoneNumber?: string | null
  displayName?: string | null
  connectionMode: WhatsAppConnectionMode
  isDefault?: boolean
  billingTimezone?: string | null
  tokenExpiresAt?: string | null
}

export type UpdateWhatsAppChannelInput = {
  displayPhoneNumber?: string | null
  displayName?: string | null
  connectionMode?: WhatsAppConnectionMode
  status?: 'active' | 'paused' | 'disconnected'
  isDefault?: boolean
  billingTimezone?: string | null
}

type ChannelRow = {
  id: string
  account_id: string
  waba_id: string
  business_portfolio_id: string | null
  credential_vault_name: string
  billing_timezone: string | null
  token_expires_at: string | null
  authorization_status: WhatsAppChannel['authorizationStatus']
  phone_number_id: string
  display_phone_number: string | null
  display_name: string | null
  connection_mode: WhatsAppConnectionMode
  is_default: number
  status: string
  history_sync_status: WhatsAppChannel['historySyncStatus']
  contact_sync_status: WhatsAppChannel['contactSyncStatus']
  last_error: string | null
  quality_rating: string | null
  messaging_limit: string | null
  throughput: number | null
  callback_url: string | null
  callback_verified_at: string | null
  subscription_status: string
  credentials_configured?: number
}

const SELECT_CHANNEL = `
  SELECT c.id,c.account_id,a.waba_id,a.business_portfolio_id,
         a.credential_vault_name,a.billing_timezone,a.token_expires_at,a.authorization_status,
         c.phone_number_id,c.display_phone_number,c.display_name,
         c.connection_mode,c.is_default,c.status,c.history_sync_status,
         c.contact_sync_status,c.last_error,c.quality_rating,c.messaging_limit,
         c.throughput,c.callback_url,c.callback_verified_at,c.subscription_status,
         EXISTS(SELECT 1 FROM secret_vault v WHERE v.name=a.credential_vault_name)
           AS credentials_configured
  FROM whatsapp_channels c
  JOIN whatsapp_accounts a ON a.id=c.account_id`

function mapChannel(row: ChannelRow | null): WhatsAppChannel | null {
  if (!row) return null
  return {
    id: row.id,
    accountId: row.account_id,
    wabaId: row.waba_id,
    businessPortfolioId: row.business_portfolio_id,
    credentialVaultName: row.credential_vault_name,
    billingTimezone: row.billing_timezone,
    tokenExpiresAt: row.token_expires_at,
    authorizationStatus: row.token_expires_at && Date.parse(row.token_expires_at) <= Date.now()
      ? 'expired'
      : row.authorization_status,
    phoneNumberId: row.phone_number_id,
    displayPhoneNumber: row.display_phone_number,
    displayName: row.display_name,
    connectionMode: row.connection_mode,
    isDefault: row.is_default === 1,
    status: row.status,
    historySyncStatus: row.history_sync_status,
    contactSyncStatus: row.contact_sync_status,
    lastError: row.last_error,
    qualityRating: row.quality_rating,
    messagingLimit: row.messaging_limit,
    throughput: row.throughput,
    callbackUrl: row.callback_url,
    callbackVerifiedAt: row.callback_verified_at,
    subscriptionStatus: row.subscription_status,
    credentialsConfigured: row.credentials_configured === 1,
  }
}

async function readDefault(db: D1Database): Promise<WhatsAppChannel | null> {
  const row = await db.prepare(
    `${SELECT_CHANNEL}
     WHERE c.is_default=1 AND c.status='active'
     LIMIT 1`,
  ).first<ChannelRow>()
  return mapChannel(row)
}

async function readAnyDefault(db: D1Database): Promise<WhatsAppChannel | null> {
  const row = await db.prepare(
    `${SELECT_CHANNEL} WHERE c.is_default=1 LIMIT 1`,
  ).first<ChannelRow>()
  return mapChannel(row)
}

export async function migrateLegacyDefaultChannel(
  db: D1Database,
): Promise<WhatsAppChannel | null> {
  const current = await readAnyDefault(db)
  const materialized = await db.prepare(
    'SELECT 1 AS found FROM whatsapp_channels LIMIT 1',
  ).first<{ found: number }>()
  // A configuração singleton só pode criar o primeiro canal. Depois que a
  // instalação materializa qualquer canal, inclusive pausado ou sem padrão,
  // a tabela multicanal é soberana e o par legado não pode mudar estado,
  // WABA ou preferência do operador.
  if (materialized?.found === 1) return current
  const settings = settingsDb(db)
  const [phoneNumberId, wabaId] = await Promise.all([
    settings.get('whatsapp_phone_id'),
    settings.get('whatsapp_waba_id'),
  ])
  if (!phoneNumberId?.trim() && !wabaId?.trim()) return current
  if (!phoneNumberId?.trim() || !wabaId?.trim()) return null

  const accountId = `waba_${wabaId}`
  const channelId = `phone_${phoneNumberId}`
  await db.batch([
    db.prepare(
      `INSERT OR IGNORE INTO whatsapp_accounts
         (id,waba_id,credential_vault_name,authorization_status,validated_at)
       VALUES(?1,?2,'meta_credentials','active',datetime('now'))`,
    ).bind(accountId, wabaId),
    db.prepare('UPDATE whatsapp_channels SET is_default=0 WHERE is_default=1'),
    db.prepare(
      `INSERT INTO whatsapp_channels
         (id,account_id,phone_number_id,connection_mode,is_default,status)
       VALUES(?1,?2,?3,'cloud_api_exclusive',1,'active')
       ON CONFLICT(phone_number_id) DO UPDATE SET
         account_id=excluded.account_id,
         is_default=1,
         status='active',
         updated_at=datetime('now')`,
    ).bind(channelId, accountId, phoneNumberId),
  ])
  return readDefault(db)
}

export function whatsappChannelsDb(db: D1Database) {
  return {
    async list(): Promise<WhatsAppChannel[]> {
      await migrateLegacyDefaultChannel(db)
      const rows = await db.prepare(
        `${SELECT_CHANNEL}
         WHERE c.status<>'offboarded'
         ORDER BY c.is_default DESC,c.created_at,c.id`,
      ).all<ChannelRow>()
      return rows.results.map((row) => mapChannel(row)!)
    },

    async create(input: CreateWhatsAppChannelInput): Promise<WhatsAppChannel> {
      const accountId = `waba_${input.wabaId}`
      const channelId = `phone_${input.phoneNumberId}`
      const existing = await this.getByPhoneNumberId(input.phoneNumberId)
      if (existing) throw new Error('PHONE_NUMBER_ALREADY_REGISTERED')
      const currentDefault = await readDefault(db)
      const makeDefault = input.isDefault === true || currentDefault === null
      const statements: D1PreparedStatement[] = [
        db.prepare(
          `INSERT INTO whatsapp_accounts(
             id,waba_id,business_portfolio_id,credential_vault_name,billing_timezone,token_expires_at,
             authorization_status,validated_at
           ) VALUES(?1,?2,?3,?4,?5,?6,'active',datetime('now'))
           ON CONFLICT(waba_id) DO UPDATE SET
             business_portfolio_id=COALESCE(
               excluded.business_portfolio_id,whatsapp_accounts.business_portfolio_id
             ),
             credential_vault_name=excluded.credential_vault_name,
             billing_timezone=COALESCE(excluded.billing_timezone,whatsapp_accounts.billing_timezone),
             token_expires_at=COALESCE(excluded.token_expires_at,whatsapp_accounts.token_expires_at),
             authorization_status='active',updated_at=datetime('now')`,
        ).bind(
          accountId, input.wabaId, input.businessPortfolioId ?? null,
          input.credentialVaultName, input.billingTimezone ?? null, input.tokenExpiresAt ?? null,
        ),
      ]
      if (makeDefault)
        statements.push(db.prepare('UPDATE whatsapp_channels SET is_default=0 WHERE is_default=1'))
      statements.push(db.prepare(
        `INSERT INTO whatsapp_channels(
           id,account_id,phone_number_id,display_phone_number,display_name,
           connection_mode,is_default,status,history_sync_status,contact_sync_status
         ) VALUES(?1,?2,?3,?4,?5,?6,?7,'active',?8,?9)`,
      ).bind(
        channelId, accountId, input.phoneNumberId,
        input.displayPhoneNumber ?? null, input.displayName ?? null,
        input.connectionMode, makeDefault ? 1 : 0,
        input.connectionMode === 'coexistence' ? 'pending' : 'not_applicable',
        input.connectionMode === 'coexistence' ? 'pending' : 'not_applicable',
      ))
      await db.batch(statements)
      return (await this.getById(channelId))!
    },

    async update(id: string, input: UpdateWhatsAppChannelInput): Promise<WhatsAppChannel | null> {
      const current = await this.getById(id)
      if (!current || current.status === 'offboarded') return null
      if (input.isDefault === false && current.isDefault)
        throw new Error('DEFAULT_CHANNEL_REQUIRED')
      if (input.status === 'active' && ['disconnected', 'error'].includes(current.status))
        throw new Error('CHANNEL_REAUTHORIZATION_REQUIRED')
      const statements: D1PreparedStatement[] = []
      if (input.billingTimezone !== undefined)
        statements.push(db.prepare(
          'UPDATE whatsapp_accounts SET billing_timezone=?2,updated_at=datetime(\'now\') WHERE id=?1',
        ).bind(current.accountId, input.billingTimezone))
      if (input.isDefault === true && !current.isDefault)
        statements.push(db.prepare('UPDATE whatsapp_channels SET is_default=0 WHERE is_default=1'))
      const nextMode = input.connectionMode ?? current.connectionMode
      const modeChanged = nextMode !== current.connectionMode
      statements.push(db.prepare(
        `UPDATE whatsapp_channels SET
           display_phone_number=?2,display_name=?3,connection_mode=?4,
           status=?5,is_default=?6,history_sync_status=?7,contact_sync_status=?8,
           last_error=CASE WHEN ?9=1 THEN NULL ELSE last_error END,
           updated_at=datetime('now')
         WHERE id=?1 AND status<>'offboarded'`,
      ).bind(
        id,
        input.displayPhoneNumber === undefined ? current.displayPhoneNumber : input.displayPhoneNumber,
        input.displayName === undefined ? current.displayName : input.displayName,
        nextMode,
        input.status ?? current.status,
        input.isDefault === true ? 1 : (current.isDefault ? 1 : 0),
        modeChanged ? (nextMode === 'coexistence' ? 'pending' : 'not_applicable') : current.historySyncStatus,
        modeChanged ? (nextMode === 'coexistence' ? 'pending' : 'not_applicable') : current.contactSyncStatus,
        modeChanged ? 1 : 0,
      ))
      await db.batch(statements)
      return this.getById(id)
    },

    async recordHealth(id: string, input: {
      qualityRating: string | null
      messagingLimit: string | number | null
      throughputMps: number | null
      callbackUrl: string | null
      callbackVerified: boolean
      webhookSubscribed: boolean
    }): Promise<WhatsAppChannel | null> {
      await db.prepare(
        `UPDATE whatsapp_channels SET quality_rating=?2,messaging_limit=?3,
           throughput=?4,callback_url=?5,
           callback_verified_at=CASE WHEN ?6=1 THEN datetime('now') ELSE NULL END,
           subscription_status=?7,updated_at=datetime('now')
         WHERE id=?1 AND status<>'offboarded'`,
      ).bind(
        id,
        input.qualityRating,
        input.messagingLimit == null ? null : String(input.messagingLimit),
        input.throughputMps,
        input.callbackUrl,
        input.callbackVerified ? 1 : 0,
        input.webhookSubscribed ? 'subscribed' : 'unsubscribed',
      ).run()
      return this.getById(id)
    },

    async recordThroughputObservation(id: string, input: {
      messagingLimit?: string | number | null
      throughputMps: number
      qualityRating?: string | null
    }): Promise<WhatsAppChannel | null> {
      await db.prepare(
        `UPDATE whatsapp_channels SET
           messaging_limit=COALESCE(?2,messaging_limit),
           throughput=?3,
           quality_rating=COALESCE(?4,quality_rating),
           updated_at=datetime('now')
         WHERE id=?1 AND status<>'offboarded'`,
      ).bind(
        id,
        input.messagingLimit == null ? null : String(input.messagingLimit),
        input.throughputMps,
        input.qualityRating ?? null,
      ).run()
      return this.getById(id)
    },

    async recordDisplayNameObservation(id: string, displayName: string): Promise<WhatsAppChannel | null> {
      await db.prepare(
        `UPDATE whatsapp_channels SET display_name=?2,updated_at=datetime('now')
         WHERE id=?1 AND status<>'offboarded'`,
      ).bind(id, displayName).run()
      return this.getById(id)
    },

    async offboard(id: string): Promise<WhatsAppChannel | null> {
      const current = await this.getById(id)
      if (!current || current.status === 'offboarded') return null
      if (current.isDefault) throw new Error('DEFAULT_CHANNEL_CANNOT_BE_REMOVED')
      await db.prepare(
        `UPDATE whatsapp_channels SET status='offboarded',offboarded_at=datetime('now'),
           updated_at=datetime('now') WHERE id=?1`,
      ).bind(id).run()
      return this.getById(id)
    },
    async getDefault(): Promise<WhatsAppChannel | null> {
      await migrateLegacyDefaultChannel(db)
      return readDefault(db)
    },

    async hasAny(): Promise<boolean> {
      return Boolean(await db.prepare(
        'SELECT 1 AS found FROM whatsapp_channels LIMIT 1',
      ).first<{ found: number }>())
    },

    async getById(id: string): Promise<WhatsAppChannel | null> {
      const row = await db.prepare(
        `${SELECT_CHANNEL} WHERE c.id=?1 LIMIT 1`,
      ).bind(id).first<ChannelRow>()
      return mapChannel(row)
    },

    async getByPhoneNumberId(phoneNumberId: string): Promise<WhatsAppChannel | null> {
      const row = await db.prepare(
        `${SELECT_CHANNEL} WHERE c.phone_number_id=?1 LIMIT 1`,
      ).bind(phoneNumberId).first<ChannelRow>()
      return mapChannel(row)
    },

    async getByWabaId(wabaId: string): Promise<WhatsAppChannel | null> {
      const row = await db.prepare(
        `${SELECT_CHANNEL}
         WHERE a.waba_id=?1 AND c.status='active'
         ORDER BY c.is_default DESC,c.created_at
         LIMIT 1`,
      ).bind(wabaId).first<ChannelRow>()
      return mapChannel(row)
    },

    async hasRegisteredWaba(wabaId: string): Promise<boolean> {
      const row = await db.prepare(
        `SELECT 1 AS registered
         FROM whatsapp_accounts a
         WHERE a.waba_id=?1
           AND EXISTS(
             SELECT 1 FROM whatsapp_channels c WHERE c.account_id=a.id
           )
         LIMIT 1`,
      ).bind(wabaId).first<{ registered: number }>()
      return row?.registered === 1
    },

    async recordBusinessPortfolio(
      wabaId: string,
      businessPortfolioId: string,
    ): Promise<void> {
      await db.prepare(
        `UPDATE whatsapp_accounts
         SET business_portfolio_id=?2,updated_at=datetime('now')
         WHERE waba_id=?1`,
      ).bind(wabaId, businessPortfolioId).run()
    },

    async recordTokenExpiration(wabaId: string, tokenExpiresAt: string | null): Promise<void> {
      await db.prepare(
        `UPDATE whatsapp_accounts
         SET token_expires_at=?2,authorization_status='active',validated_at=datetime('now'),
             updated_at=datetime('now')
         WHERE waba_id=?1`,
      ).bind(wabaId, tokenExpiresAt).run()
    },

    async recordAuthorizedReconnect(id: string): Promise<WhatsAppChannel | null> {
      await db.prepare(
        `UPDATE whatsapp_channels
         SET status='active',last_error=NULL,reconnected_at=datetime('now'),
             updated_at=datetime('now')
         WHERE id=?1 AND status<>'offboarded'`,
      ).bind(id).run()
      return this.getById(id)
    },

    async listByWabaId(wabaId: string): Promise<WhatsAppChannel[]> {
      const rows = await db.prepare(
        `${SELECT_CHANNEL}
         WHERE a.waba_id=?1
         ORDER BY c.is_default DESC,c.created_at,c.id`,
      ).bind(wabaId).all<ChannelRow>()
      return rows.results.map((row) => mapChannel(row)!)
    },
  }
}
