-- SmartZap schema 3 -> 4
-- Fundação expansiva e compatível para múltiplas WABAs e números.
-- Os campos globais permanecem disponíveis durante a transição.

CREATE TABLE IF NOT EXISTS whatsapp_accounts (
  id TEXT PRIMARY KEY,
  waba_id TEXT NOT NULL UNIQUE,
  display_name TEXT,
  business_portfolio_id TEXT,
  credential_vault_name TEXT NOT NULL DEFAULT 'meta_credentials',
  authorization_status TEXT NOT NULL DEFAULT 'active'
    CHECK (authorization_status IN ('pending','active','expired','revoked','error')),
  billing_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (billing_status IN ('unknown','active','restricted','past_due')),
  subscription_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (subscription_status IN ('unknown','subscribed','unsubscribed','error')),
  validated_at TEXT,
  disconnected_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS whatsapp_channels (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES whatsapp_accounts(id) ON DELETE RESTRICT,
  phone_number_id TEXT NOT NULL UNIQUE,
  display_phone_number TEXT,
  display_name TEXT,
  connection_mode TEXT NOT NULL DEFAULT 'cloud_api_exclusive'
    CHECK (connection_mode IN ('cloud_api_exclusive','coexistence')),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('pending','active','paused','disconnected','offboarded','error')),
  quality_rating TEXT,
  messaging_limit TEXT,
  throughput INTEGER,
  callback_url TEXT,
  callback_verified_at TEXT,
  subscription_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (subscription_status IN ('unknown','subscribed','unsubscribed','error')),
  history_sync_status TEXT NOT NULL DEFAULT 'not_applicable'
    CHECK (history_sync_status IN ('not_applicable','pending','syncing','complete','failed')),
  contact_sync_status TEXT NOT NULL DEFAULT 'not_applicable'
    CHECK (contact_sync_status IN ('not_applicable','pending','syncing','complete','failed')),
  offboarded_at TEXT,
  reconnected_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_channels_single_default
ON whatsapp_channels(is_default) WHERE is_default = 1;

CREATE INDEX IF NOT EXISTS idx_whatsapp_channels_account
ON whatsapp_channels(account_id, status);

INSERT OR IGNORE INTO whatsapp_accounts(id,waba_id,credential_vault_name,authorization_status,validated_at)
SELECT 'waba_' || w.value,w.value,'meta_credentials','active',datetime('now')
FROM settings w
WHERE w.key='whatsapp_waba_id' AND trim(w.value)<>''
  AND EXISTS (
    SELECT 1 FROM settings p
    WHERE p.key='whatsapp_phone_id' AND trim(p.value)<>''
  );

INSERT OR IGNORE INTO whatsapp_channels(
  id,account_id,phone_number_id,connection_mode,is_default,status,
  subscription_status,history_sync_status,contact_sync_status
)
SELECT
  'phone_' || p.value,
  'waba_' || w.value,
  p.value,
  'cloud_api_exclusive',
  1,
  'active',
  'unknown',
  'not_applicable',
  'not_applicable'
FROM settings p
JOIN settings w ON w.key='whatsapp_waba_id' AND trim(w.value)<>''
WHERE p.key='whatsapp_phone_id' AND trim(p.value)<>'';
