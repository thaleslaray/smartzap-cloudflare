-- SmartZap schema 6 -> 7. Rebuild coordenado; exige checkpoint D1.
PRAGMA defer_foreign_keys = ON;

-- D1 mantém foreign_keys ligado. Derrubar a tabela pai dispara CASCADE/SET NULL
-- mesmo com defer_foreign_keys, portanto a árvore dependente precisa ser
-- preservada explicitamente durante a reconstrução.
CREATE TABLE _sz_0007_conversation_messages AS SELECT * FROM conversation_messages;
CREATE TABLE _sz_0007_ai_drafts AS SELECT * FROM ai_drafts;
CREATE TABLE _sz_0007_conversation_draft_sends AS SELECT * FROM conversation_draft_sends;
CREATE TABLE _sz_0007_conversation_labels AS SELECT * FROM conversation_labels;
CREATE TABLE _sz_0007_conversation_notes AS SELECT * FROM conversation_notes;
CREATE TABLE _sz_0007_conversation_media AS SELECT * FROM conversation_media;
CREATE TABLE _sz_0007_workflow_waits AS SELECT * FROM workflow_waits;
CREATE TABLE _sz_0007_conversation_attributions AS SELECT * FROM conversation_attributions;
CREATE TABLE _sz_0007_conversion_events AS SELECT * FROM conversion_events;
CREATE TABLE _sz_0007_conversion_outbox AS SELECT * FROM conversion_outbox;
CREATE TABLE _sz_0007_conversion_attempts AS SELECT * FROM conversion_attempts;
CREATE TABLE _sz_0007_ai_run_links AS
SELECT id, conversation_id FROM ai_runs WHERE conversation_id IS NOT NULL;

UPDATE conversion_events SET correction_of = NULL WHERE correction_of IS NOT NULL;
DELETE FROM conversion_events;
DELETE FROM conversation_draft_sends;
DELETE FROM ai_drafts;
DELETE FROM conversation_labels;
DELETE FROM conversation_notes;
DELETE FROM conversation_media;
DELETE FROM workflow_waits;
DELETE FROM conversation_attributions;
DELETE FROM conversation_messages;
UPDATE ai_runs SET conversation_id = NULL WHERE conversation_id IS NOT NULL;

CREATE TABLE conversations_scoped (
  id TEXT PRIMARY KEY,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  wa_id TEXT NOT NULL,
  last_message_at INTEGER,
  last_message_preview TEXT CHECK (last_message_preview IS NULL OR length(last_message_preview) <= 240),
  unread_count INTEGER NOT NULL DEFAULT 0 CHECK (unread_count >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  ai_enabled INTEGER NOT NULL DEFAULT 0 CHECK (ai_enabled IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  mode TEXT NOT NULL DEFAULT 'human' CHECK (mode IN ('human', 'bot')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  automation_paused_until INTEGER,
  handoff_reason TEXT CHECK (handoff_reason IS NULL OR length(handoff_reason) <= 500),
  handoff_at TEXT,
  human_mode_expires_at INTEGER,
  ai_agent_id TEXT REFERENCES ai_agents(id) ON DELETE SET NULL,
  channel_id TEXT REFERENCES whatsapp_channels(id) ON DELETE SET NULL
);

INSERT INTO conversations_scoped (
  id,contact_id,wa_id,last_message_at,last_message_preview,unread_count,
  created_at,updated_at,ai_enabled,status,mode,priority,
  automation_paused_until,handoff_reason,handoff_at,human_mode_expires_at,
  ai_agent_id,channel_id
)
SELECT
  id,contact_id,wa_id,last_message_at,last_message_preview,unread_count,
  created_at,updated_at,ai_enabled,status,mode,priority,
  automation_paused_until,handoff_reason,handoff_at,human_mode_expires_at,
  ai_agent_id,channel_id
FROM conversations;

DROP TABLE conversations;
ALTER TABLE conversations_scoped RENAME TO conversations;

CREATE UNIQUE INDEX idx_conversations_contact_channel
ON conversations(contact_id,channel_id) WHERE channel_id IS NOT NULL;
CREATE UNIQUE INDEX idx_conversations_wa_channel
ON conversations(wa_id,channel_id) WHERE channel_id IS NOT NULL;
CREATE UNIQUE INDEX idx_conversations_contact_legacy
ON conversations(contact_id) WHERE channel_id IS NULL;
CREATE UNIQUE INDEX idx_conversations_wa_legacy
ON conversations(wa_id) WHERE channel_id IS NULL;
CREATE INDEX idx_conversations_recent ON conversations(last_message_at DESC);
CREATE INDEX idx_conversations_operations ON conversations(status,mode,priority,last_message_at DESC);
CREATE INDEX idx_conversations_human_mode_expiration ON conversations(mode,human_mode_expires_at);
CREATE INDEX idx_conversations_agent ON conversations(ai_agent_id,status,mode,last_message_at DESC);
CREATE INDEX idx_conversations_channel ON conversations(channel_id,updated_at DESC);

INSERT INTO conversation_messages SELECT * FROM _sz_0007_conversation_messages;
INSERT INTO ai_drafts SELECT * FROM _sz_0007_ai_drafts;
INSERT INTO conversation_draft_sends SELECT * FROM _sz_0007_conversation_draft_sends;
INSERT INTO conversation_labels SELECT * FROM _sz_0007_conversation_labels;
INSERT INTO conversation_notes SELECT * FROM _sz_0007_conversation_notes;
INSERT INTO conversation_media SELECT * FROM _sz_0007_conversation_media;
INSERT INTO workflow_waits SELECT * FROM _sz_0007_workflow_waits;
INSERT INTO conversation_attributions SELECT * FROM _sz_0007_conversation_attributions;
INSERT INTO conversion_events SELECT * FROM _sz_0007_conversion_events;
INSERT INTO conversion_outbox SELECT * FROM _sz_0007_conversion_outbox;
INSERT INTO conversion_attempts SELECT * FROM _sz_0007_conversion_attempts;
UPDATE ai_runs
SET conversation_id = (
  SELECT link.conversation_id FROM _sz_0007_ai_run_links link WHERE link.id = ai_runs.id
)
WHERE id IN (SELECT id FROM _sz_0007_ai_run_links);

DROP TABLE _sz_0007_conversion_attempts;
DROP TABLE _sz_0007_conversion_outbox;
DROP TABLE _sz_0007_conversion_events;
DROP TABLE _sz_0007_conversation_attributions;
DROP TABLE _sz_0007_workflow_waits;
DROP TABLE _sz_0007_conversation_media;
DROP TABLE _sz_0007_conversation_notes;
DROP TABLE _sz_0007_conversation_labels;
DROP TABLE _sz_0007_conversation_draft_sends;
DROP TABLE _sz_0007_ai_drafts;
DROP TABLE _sz_0007_conversation_messages;
DROP TABLE _sz_0007_ai_run_links;
