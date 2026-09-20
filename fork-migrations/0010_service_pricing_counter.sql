-- SmartZap schema 9 -> 10
-- Preserva o instante informado pela Meta para contabilizar franquias mensais
-- por numero sem depender do horario de chegada do webhook.

ALTER TABLE status_events ADD COLUMN provider_timestamp INTEGER;
ALTER TABLE whatsapp_accounts ADD COLUMN billing_timezone TEXT;

CREATE INDEX IF NOT EXISTS idx_status_events_service_pricing
ON status_events(channel_id,provider_timestamp,message_id)
WHERE event_kind='message_status' AND status IN ('delivered','read');
