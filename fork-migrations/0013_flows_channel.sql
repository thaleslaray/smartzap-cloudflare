-- SmartZap schema 12 -> 13
-- Associa cada MiniApp ao numero/WABA que possui o Flow remoto.

ALTER TABLE flows ADD COLUMN channel_id TEXT REFERENCES whatsapp_channels(id) ON DELETE SET NULL;

UPDATE flows
SET channel_id=(
  SELECT id FROM whatsapp_channels
  WHERE is_default=1 AND status<>'offboarded'
  LIMIT 1
)
WHERE channel_id IS NULL;

CREATE INDEX idx_flows_channel ON flows(channel_id,updated_at DESC,id);
