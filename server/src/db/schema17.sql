-- Tablero de WhatsApp: lugar elegido a mano, etiquetas, destacado y responsable de cada tarjeta.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS board_pos double precision;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS board_tags text[] NOT NULL DEFAULT '{}';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS board_star boolean NOT NULL DEFAULT false;
ALTER TABLE wa_conversations ADD COLUMN IF NOT EXISTS board_pos double precision;
ALTER TABLE wa_conversations ADD COLUMN IF NOT EXISTS board_tags text[] NOT NULL DEFAULT '{}';
ALTER TABLE wa_conversations ADD COLUMN IF NOT EXISTS board_star boolean NOT NULL DEFAULT false;
ALTER TABLE wa_conversations ADD COLUMN IF NOT EXISTS assigned_to int REFERENCES users(id);
-- Columnas propias, tarjetas quitadas del tablero, fotos de perfil y archivos enviados.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS board_col text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS board_hidden boolean NOT NULL DEFAULT false;
ALTER TABLE wa_conversations ADD COLUMN IF NOT EXISTS board_hidden boolean NOT NULL DEFAULT false;
ALTER TABLE wa_conversations DROP CONSTRAINT IF EXISTS wa_conversations_stage_check;
ALTER TABLE wa_conversations ADD COLUMN IF NOT EXISTS avatar bytea;
ALTER TABLE wa_conversations ADD COLUMN IF NOT EXISTS avatar_at timestamptz;
CREATE TABLE IF NOT EXISTS wa_files (id serial PRIMARY KEY, name text NOT NULL, mime text NOT NULL, data bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS file_id int REFERENCES wa_files(id) ON DELETE SET NULL;
ALTER TABLE wa_messages ADD COLUMN IF NOT EXISTS file_id int REFERENCES wa_files(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS wa_messages_created ON wa_messages (created_at);
