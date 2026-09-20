ALTER TABLE conversation_messages ADD COLUMN edited_at INTEGER CHECK (edited_at IS NULL OR edited_at >= 0);
ALTER TABLE conversation_messages ADD COLUMN revoked_at INTEGER CHECK (revoked_at IS NULL OR revoked_at >= 0);
ALTER TABLE conversation_messages ADD COLUMN last_mutation_at INTEGER CHECK (last_mutation_at IS NULL OR last_mutation_at >= 0);
