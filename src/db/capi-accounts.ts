export type CapiAccountConfig = {
  accountId: string;
  enabled: boolean;
  datasetId: string | null;
  adAccountId: string | null;
  datasetVerifiedAt: string | null;
  marketingAccessConfirmed: boolean;
  operatingMode: "direct" | "partner" | null;
  ownBusinessDataConfirmed: boolean;
  manageEventsAdvancedAccessConfirmed: boolean;
  canaryEventId: string | null;
  canaryAcceptedAt: string | null;
  canaryDatasetId: string | null;
};

type CapiAccountRow = {
  account_id: string;
  enabled: number;
  dataset_id: string | null;
  ad_account_id: string | null;
  dataset_verified_at: string | null;
  marketing_access_confirmed: number;
  operating_mode: "direct" | "partner" | null;
  own_business_data_confirmed: number;
  manage_events_advanced_access_confirmed: number;
  canary_event_id: string | null;
  canary_accepted_at: string | null;
  canary_dataset_id: string | null;
};

function map(row: CapiAccountRow): CapiAccountConfig {
  return {
    accountId: row.account_id,
    enabled: row.enabled === 1,
    datasetId: row.dataset_id,
    adAccountId: row.ad_account_id,
    datasetVerifiedAt: row.dataset_verified_at,
    marketingAccessConfirmed: row.marketing_access_confirmed === 1,
    operatingMode: row.operating_mode,
    ownBusinessDataConfirmed: row.own_business_data_confirmed === 1,
    manageEventsAdvancedAccessConfirmed: row.manage_events_advanced_access_confirmed === 1,
    canaryEventId: row.canary_event_id,
    canaryAcceptedAt: row.canary_accepted_at,
    canaryDatasetId: row.canary_dataset_id,
  };
}

export function capiAccountsDb(db: D1Database) {
  return {
    async get(accountId: string): Promise<CapiAccountConfig> {
      const row = await db.prepare(
        "SELECT * FROM whatsapp_account_capi WHERE account_id=?1",
      ).bind(accountId).first<CapiAccountRow>();
      if (row) return map(row);
      await db.prepare(
        `INSERT OR IGNORE INTO whatsapp_account_capi(
           account_id,enabled,dataset_id,ad_account_id,dataset_verified_at,marketing_access_confirmed,
           operating_mode,own_business_data_confirmed,manage_events_advanced_access_confirmed,
           canary_event_id,canary_accepted_at,canary_dataset_id
         )
         SELECT a.id,
           CASE WHEN (SELECT value FROM settings WHERE key='capi_enabled')='true' THEN 1 ELSE 0 END,
           NULLIF((SELECT value FROM settings WHERE key='capi_dataset_id'),''),
           NULL,
           NULLIF((SELECT value FROM settings WHERE key='capi_dataset_verified_at'),''),
           CASE WHEN (SELECT value FROM settings WHERE key='capi_marketing_access_confirmed')='true' THEN 1 ELSE 0 END,
           CASE WHEN (SELECT value FROM settings WHERE key='capi_operating_mode') IN ('direct','partner')
             THEN (SELECT value FROM settings WHERE key='capi_operating_mode') ELSE NULL END,
           CASE WHEN (SELECT value FROM settings WHERE key='capi_own_business_data_confirmed')='true' THEN 1 ELSE 0 END,
           CASE WHEN (SELECT value FROM settings WHERE key='capi_manage_events_advanced_access_confirmed')='true' THEN 1 ELSE 0 END,
           NULLIF((SELECT value FROM settings WHERE key='capi_canary_event_id'),''),
           NULLIF((SELECT value FROM settings WHERE key='capi_canary_accepted_at'),''),
           NULLIF((SELECT value FROM settings WHERE key='capi_canary_dataset_id'),'')
         FROM whatsapp_accounts a
         JOIN whatsapp_channels c ON c.account_id=a.id AND c.is_default=1
         WHERE a.id=?1 AND (
           (SELECT value FROM settings WHERE key='capi_dataset_verified_waba_id')=a.waba_id OR
           (SELECT value FROM settings WHERE key='capi_canary_waba_id')=a.waba_id
         )`,
      ).bind(accountId).run();
      await db.prepare(
        "INSERT OR IGNORE INTO whatsapp_account_capi(account_id) VALUES(?1)",
      ).bind(accountId).run();
      const created = await db.prepare(
        "SELECT * FROM whatsapp_account_capi WHERE account_id=?1",
      ).bind(accountId).first<CapiAccountRow>();
      if (!created) throw new Error("não foi possível criar a configuração CAPI da WABA");
      return map(created);
    },

    async update(accountId: string, input: Partial<Omit<CapiAccountConfig, "accountId">>) {
      await this.get(accountId);
      const current = await this.get(accountId);
      await db.prepare(
        `UPDATE whatsapp_account_capi SET
          enabled=?2,dataset_id=?3,ad_account_id=?4,dataset_verified_at=?5,
          marketing_access_confirmed=?6,operating_mode=?7,
          own_business_data_confirmed=?8,manage_events_advanced_access_confirmed=?9,
          canary_event_id=?10,canary_accepted_at=?11,canary_dataset_id=?12,
          updated_at=datetime('now') WHERE account_id=?1`,
      ).bind(
        accountId,
        (input.enabled ?? current.enabled) ? 1 : 0,
        input.datasetId === undefined ? current.datasetId : input.datasetId,
        input.adAccountId === undefined ? current.adAccountId : input.adAccountId,
        input.datasetVerifiedAt === undefined ? current.datasetVerifiedAt : input.datasetVerifiedAt,
        (input.marketingAccessConfirmed ?? current.marketingAccessConfirmed) ? 1 : 0,
        input.operatingMode === undefined ? current.operatingMode : input.operatingMode,
        (input.ownBusinessDataConfirmed ?? current.ownBusinessDataConfirmed) ? 1 : 0,
        (input.manageEventsAdvancedAccessConfirmed ?? current.manageEventsAdvancedAccessConfirmed) ? 1 : 0,
        input.canaryEventId === undefined ? current.canaryEventId : input.canaryEventId,
        input.canaryAcceptedAt === undefined ? current.canaryAcceptedAt : input.canaryAcceptedAt,
        input.canaryDatasetId === undefined ? current.canaryDatasetId : input.canaryDatasetId,
      ).run();
      return this.get(accountId);
    },
  };
}
