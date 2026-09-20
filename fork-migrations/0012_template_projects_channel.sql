-- SmartZap schema 11 -> 12
-- Associa cada fabrica de templates ao canal/WABA em que seus itens serao
-- sincronizados e publicados. Projetos legados seguem no canal padrao.

ALTER TABLE template_projects ADD COLUMN channel_id TEXT REFERENCES whatsapp_channels(id) ON DELETE SET NULL;

UPDATE template_projects
SET channel_id=(
  SELECT id FROM whatsapp_channels
  WHERE is_default=1 AND status<>'offboarded'
  LIMIT 1
)
WHERE channel_id IS NULL;

CREATE INDEX idx_template_projects_channel
ON template_projects(channel_id,updated_at DESC,id);
