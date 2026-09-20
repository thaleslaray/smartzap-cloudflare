-- SmartZap schema 14 -> 15
-- Isola cada retrato de Ads Insights na WABA que autorizou a consulta.

ALTER TABLE conversion_reconciliation_runs
ADD COLUMN account_id TEXT REFERENCES whatsapp_accounts(id) ON DELETE SET NULL;

UPDATE conversion_reconciliation_runs
SET account_id=(
  SELECT account_id FROM whatsapp_channels WHERE is_default=1 LIMIT 1
)
WHERE account_id IS NULL;

CREATE INDEX idx_conversion_reconciliation_runs_account
ON conversion_reconciliation_runs(account_id,started_at DESC,id DESC);
