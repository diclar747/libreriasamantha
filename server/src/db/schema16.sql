-- WhatsApp directo con QR: sesión del dispositivo vinculado (cifrada) y datos para bajar los archivos recibidos.
CREATE TABLE IF NOT EXISTS wa_auth (id text PRIMARY KEY, value text NOT NULL);
ALTER TABLE wa_messages ADD COLUMN IF NOT EXISTS raw text;
