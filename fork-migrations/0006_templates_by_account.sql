-- Isola variantes de template por conta WhatsApp. O account_id vazio
-- representa somente instalações legadas ainda sem canal materializado.
CREATE TABLE templates_scoped (
  account_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  language TEXT NOT NULL,
  meta_id TEXT,
  category TEXT NOT NULL,
  status TEXT NOT NULL,
  components TEXT,
  synced_at TEXT NOT NULL DEFAULT (datetime('now')),
  quality_score TEXT,
  quality_updated_at TEXT,
  status_reason TEXT,
  status_detail TEXT,
  status_recommendation TEXT,
  status_event_at INTEGER,
  quality_event_at INTEGER,
  pending_category TEXT,
  category_update_at INTEGER,
  category_event_at INTEGER,
  PRIMARY KEY (account_id, name, language)
);

INSERT INTO templates_scoped (
  account_id,name,language,meta_id,category,status,components,synced_at,
  quality_score,quality_updated_at,status_reason,status_detail,
  status_recommendation,status_event_at,quality_event_at,pending_category,
  category_update_at,category_event_at
)
SELECT
  COALESCE(account_id,''),name,language,meta_id,category,status,components,synced_at,
  quality_score,quality_updated_at,status_reason,status_detail,
  status_recommendation,status_event_at,quality_event_at,pending_category,
  category_update_at,category_event_at
FROM templates;

DROP TABLE templates;
ALTER TABLE templates_scoped RENAME TO templates;

CREATE UNIQUE INDEX idx_templates_meta_id
ON templates(account_id,meta_id) WHERE meta_id IS NOT NULL;
CREATE INDEX idx_templates_status ON templates(account_id,status);
