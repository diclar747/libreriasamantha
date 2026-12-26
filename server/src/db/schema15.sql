-- WhatsApp por Winsap: envío real, conversaciones (CRM) y vínculo con los pedidos.

-- Teléfono en el formato que usa WhatsApp: solo dígitos y con código de país (0981 123 456 → 595981123456).
-- Es la misma regla que normPhone() en winsap.ts: si cambia una, cambia la otra.
CREATE OR REPLACE FUNCTION wa_phone(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN d ~ '^5950[0-9]{8,9}$' THEN '595' || substr(d, 5)
    WHEN d ~ '^595[0-9]{8,9}$' THEN d
    WHEN d ~ '^0[0-9]{8,9}$' THEN '595' || substr(d, 2)
    WHEN d ~ '^9[0-9]{8}$' THEN '595' || d
    WHEN length(d) BETWEEN 10 AND 15 AND d !~ '^0' THEN d
  END FROM (SELECT regexp_replace(regexp_replace(COALESCE(t, ''), '[^0-9]', '', 'g'), '^00', '') AS d) x
$$;

-- 'skipped': no se mandó a propósito (WhatsApp sin conectar o ese tipo de aviso apagado). Queda a la vista con su motivo.
ALTER TABLE outbox DROP CONSTRAINT IF EXISTS outbox_status_check;
ALTER TABLE outbox ADD CONSTRAINT outbox_status_check CHECK (status IN ('queued','sent','failed','skipped'));
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'auto';
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS provider_id text;
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS delivery text;
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS next_try_at timestamptz;
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
CREATE INDEX IF NOT EXISTS outbox_queued ON outbox (id) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS outbox_provider ON outbox (provider_id);
CREATE INDEX IF NOT EXISTS outbox_sent_at ON outbox (sent_at);

-- Una conversación por contacto. key = teléfono normalizado, o el chat_id si WhatsApp no muestra el número.
CREATE TABLE IF NOT EXISTS wa_conversations (
  id serial PRIMARY KEY,
  key text NOT NULL UNIQUE,
  phone text,
  chat_id text,
  name text,
  custom_name text,
  note text,
  stage text NOT NULL DEFAULT 'waiting' CHECK (stage IN ('waiting','pending','processing','sent','done')),
  archived boolean NOT NULL DEFAULT false,
  unread int NOT NULL DEFAULT 0,
  last_text text,
  last_direction text,
  last_at timestamptz,
  last_in_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wa_conversations_last ON wa_conversations (last_at DESC);
CREATE TABLE IF NOT EXISTS wa_messages (
  id bigserial PRIMARY KEY,
  conversation_id int NOT NULL REFERENCES wa_conversations(id) ON DELETE CASCADE,
  provider_id text UNIQUE,
  outbox_id int UNIQUE REFERENCES outbox(id) ON DELETE SET NULL,
  direction text NOT NULL CHECK (direction IN ('incoming','outgoing')),
  type text NOT NULL DEFAULT 'text',
  body text,
  media jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'received',
  error text,
  user_id int REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wa_messages_conv ON wa_messages (conversation_id, created_at);
-- Avisos ya procesados: Winsap puede repetir el mismo.
CREATE TABLE IF NOT EXISTS wa_events (id text PRIMARY KEY, received_at timestamptz NOT NULL DEFAULT now());

-- Chat desde el que el cliente mandó el pedido, cuando escribió desde un número distinto al que puso en la compra.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS wa_chat text;
CREATE INDEX IF NOT EXISTS orders_wa_key ON orders ((COALESCE(wa_chat, wa_phone(phone))));
