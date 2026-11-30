-- Correo al que se envía la factura electrónica de cada venta del POS (obligatorio con OñeTema activo).
-- Migración aditiva: no borra datos.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS invoice_email text;

-- A qué correo se mandó cada comprobante y qué respondió OñeTema sobre el envío (para poder verificarlo desde Facturación).
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS email_status text;   -- sent | not_confirmed | none
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS email_message text;
