-- SmartZap schema 10 -> 11
-- Vincula cada rascunho ao canal/WABA de origem e permite nomes iguais em
-- canais diferentes, preservando os rascunhos legados no canal padrao.

CREATE TABLE template_drafts_multichannel (
  id TEXT PRIMARY KEY,
  channel_id TEXT REFERENCES whatsapp_channels(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'pt_BR',
  category TEXT NOT NULL CHECK (category IN ('MARKETING','UTILITY','AUTHENTICATION')),
  components TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTING','FAILED')),
  error_detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(channel_id,name)
);

INSERT INTO template_drafts_multichannel (
  id,channel_id,name,language,category,components,status,error_detail,created_at,updated_at
)
SELECT
  id,
  (SELECT id FROM whatsapp_channels WHERE is_default=1 AND status<>'offboarded' LIMIT 1),
  name,language,category,components,status,error_detail,created_at,updated_at
FROM template_drafts;

DROP TABLE template_drafts;
ALTER TABLE template_drafts_multichannel RENAME TO template_drafts;
CREATE INDEX idx_template_drafts_updated ON template_drafts(updated_at DESC, id);
CREATE INDEX idx_template_drafts_channel ON template_drafts(channel_id,updated_at DESC, id);
