-- SmartZap schema 13 -> 14
-- Move configuracao de CAPI/Dataset do singleton para a WABA proprietaria.

CREATE TABLE whatsapp_account_capi (
  account_id TEXT PRIMARY KEY REFERENCES whatsapp_accounts(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  dataset_id TEXT,
  dataset_verified_at TEXT,
  marketing_access_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (marketing_access_confirmed IN (0,1)),
  operating_mode TEXT CHECK (operating_mode IS NULL OR operating_mode IN ('direct','partner')),
  own_business_data_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (own_business_data_confirmed IN (0,1)),
  manage_events_advanced_access_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (manage_events_advanced_access_confirmed IN (0,1)),
  canary_event_id TEXT,
  canary_accepted_at TEXT,
  canary_dataset_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO whatsapp_account_capi(
  account_id,enabled,dataset_id,dataset_verified_at,marketing_access_confirmed,
  operating_mode,own_business_data_confirmed,manage_events_advanced_access_confirmed,
  canary_event_id,canary_accepted_at,canary_dataset_id
)
SELECT a.id,
  CASE WHEN (SELECT value FROM settings WHERE key='capi_enabled')='true' THEN 1 ELSE 0 END,
  NULLIF((SELECT value FROM settings WHERE key='capi_dataset_id'),''),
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
WHERE (SELECT value FROM settings WHERE key='capi_dataset_verified_waba_id')=a.waba_id
   OR (SELECT value FROM settings WHERE key='capi_canary_waba_id')=a.waba_id;
