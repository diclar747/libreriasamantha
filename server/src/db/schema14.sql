-- Envíos con cobro pendiente (contra entrega / la transportadora cobra después): el artículo sale del stock al despachar
-- y la venta queda "pendiente de cobro" hasta registrar el pago. Datos del envío: transportadora, guía, dirección, nota.
-- Migración aditiva: no borra datos.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS shipment jsonb;
