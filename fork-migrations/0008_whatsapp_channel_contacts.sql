CREATE TABLE whatsapp_channel_contacts (
  channel_id TEXT NOT NULL REFERENCES whatsapp_channels(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','removed')),
  source_updated_at TEXT NOT NULL,
  display_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (channel_id, contact_id)
);

CREATE INDEX idx_whatsapp_channel_contacts_contact
ON whatsapp_channel_contacts(contact_id, state);
