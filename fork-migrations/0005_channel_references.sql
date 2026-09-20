-- SmartZap schema 4 -> 5
-- Referências expansivas; colunas permanecem anuláveis durante a transição.
ALTER TABLE conversations ADD COLUMN channel_id TEXT REFERENCES whatsapp_channels(id) ON DELETE SET NULL;
ALTER TABLE conversation_messages ADD COLUMN channel_id TEXT REFERENCES whatsapp_channels(id) ON DELETE SET NULL;
ALTER TABLE status_events ADD COLUMN channel_id TEXT REFERENCES whatsapp_channels(id) ON DELETE SET NULL;
ALTER TABLE campaigns ADD COLUMN channel_id TEXT REFERENCES whatsapp_channels(id) ON DELETE SET NULL;
ALTER TABLE conversation_draft_sends ADD COLUMN channel_id TEXT REFERENCES whatsapp_channels(id) ON DELETE SET NULL;
ALTER TABLE pricing_analytics_points ADD COLUMN channel_id TEXT REFERENCES whatsapp_channels(id) ON DELETE SET NULL;
ALTER TABLE templates ADD COLUMN account_id TEXT REFERENCES whatsapp_accounts(id) ON DELETE SET NULL;
ALTER TABLE conversation_attributions ADD COLUMN channel_id TEXT REFERENCES whatsapp_channels(id) ON DELETE SET NULL;

UPDATE conversation_messages
SET channel_id=(SELECT id FROM whatsapp_channels WHERE phone_number_id=conversation_messages.phone_number_id LIMIT 1)
WHERE channel_id IS NULL;

UPDATE status_events
SET channel_id=(SELECT id FROM whatsapp_channels WHERE phone_number_id=status_events.phone_number_id LIMIT 1)
WHERE channel_id IS NULL AND phone_number_id IS NOT NULL;

UPDATE conversation_draft_sends
SET channel_id=(SELECT id FROM whatsapp_channels WHERE phone_number_id=conversation_draft_sends.phone_number_id LIMIT 1)
WHERE channel_id IS NULL;

UPDATE pricing_analytics_points
SET channel_id=(SELECT id FROM whatsapp_channels WHERE phone_number_id=pricing_analytics_points.phone_number_id LIMIT 1)
WHERE channel_id IS NULL AND phone_number_id IS NOT NULL;

UPDATE conversation_attributions
SET channel_id=(SELECT id FROM whatsapp_channels WHERE phone_number_id=conversation_attributions.phone_number_id LIMIT 1)
WHERE channel_id IS NULL;

UPDATE conversations
SET channel_id=COALESCE(
  (SELECT m.channel_id FROM conversation_messages m
   WHERE m.conversation_id=conversations.id AND m.channel_id IS NOT NULL
   ORDER BY m.meta_timestamp DESC,m.id DESC LIMIT 1),
  (SELECT id FROM whatsapp_channels WHERE is_default=1 LIMIT 1)
)
WHERE channel_id IS NULL;

UPDATE campaigns
SET channel_id=(SELECT id FROM whatsapp_channels WHERE is_default=1 LIMIT 1)
WHERE channel_id IS NULL;

UPDATE templates
SET account_id=(SELECT account_id FROM whatsapp_channels WHERE is_default=1 LIMIT 1)
WHERE account_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_conversations_channel ON conversations(channel_id,updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversation_messages_channel ON conversation_messages(channel_id,meta_timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_status_events_channel ON status_events(channel_id,received_at DESC);
CREATE INDEX IF NOT EXISTS idx_campaigns_channel ON campaigns(channel_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversation_draft_sends_channel ON conversation_draft_sends(channel_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pricing_analytics_channel ON pricing_analytics_points(channel_id,period_start,period_end);
CREATE INDEX IF NOT EXISTS idx_templates_account ON templates(account_id,status);
CREATE INDEX IF NOT EXISTS idx_conversation_attributions_channel ON conversation_attributions(channel_id,occurred_at DESC);
