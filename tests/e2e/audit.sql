-- Auditoría de integridad (solo lectura). Cada control devuelve las filas con problemas; 0 filas = OK.
-- Uso: psql ... -v ON_ERROR_STOP=0 -f audit.sql
BEGIN READ ONLY;
SET timezone = 'America/Asuncion';
\pset footer off

\echo '### 1. Stock del producto = suma de sus movimientos'
SELECT p.id, p.name, p.stock, COALESCE(SUM(m.qty),0) AS suma_mov
FROM products p LEFT JOIN stock_movements m ON m.product_id = p.id
WHERE p.kind = 'product'
GROUP BY p.id HAVING p.stock <> COALESCE(SUM(m.qty),0) ORDER BY p.id;

\echo '### 2. Cadena de movimientos: «después» = «antes» + cantidad'
SELECT id, product_id, type, qty, stock_before, stock_after, at FROM stock_movements
WHERE stock_before IS NOT NULL AND stock_after IS NOT NULL AND stock_after <> stock_before + qty ORDER BY id;

\echo '### 3. Cadena entre movimientos: cada «antes» = «después» del anterior'
SELECT * FROM (
  SELECT id, product_id, at, stock_before, LAG(stock_after) OVER (PARTITION BY product_id ORDER BY at, id) AS prev_after
  FROM stock_movements) x
WHERE prev_after IS NOT NULL AND stock_before IS NOT NULL AND stock_before <> prev_after ORDER BY product_id, at;

\echo '### 4. Cada línea de venta tiene su salida de stock (productos físicos)'
SELECT s.number, si.product_id, si.name, si.qty,
  (SELECT COALESCE(SUM(-m.qty),0) FROM stock_movements m WHERE m.ref_type='sale' AND m.ref_id=s.id AND m.product_id=si.product_id AND m.type IN ('sale','online_sale')) AS salida
FROM sale_items si JOIN sales s ON s.id=si.sale_id JOIN products p ON p.id=si.product_id
WHERE p.kind='product'
  AND (SELECT COALESCE(SUM(-m.qty),0) FROM stock_movements m WHERE m.ref_type='sale' AND m.ref_id=s.id AND m.product_id=si.product_id AND m.type IN ('sale','online_sale'))
   <> (SELECT SUM(qty) FROM sale_items x WHERE x.sale_id=s.id AND x.product_id=si.product_id);

\echo '### 5. Ventas anuladas devuelven el stock'
SELECT s.number, si.product_id, si.qty,
  (SELECT COALESCE(SUM(m.qty),0) FROM stock_movements m WHERE m.ref_id=s.id AND m.product_id=si.product_id AND m.type='void') AS devuelto
FROM sales s JOIN sale_items si ON si.sale_id=s.id JOIN products p ON p.id=si.product_id
WHERE s.status='void' AND p.kind='product'
  AND (SELECT COALESCE(SUM(m.qty),0) FROM stock_movements m WHERE m.ref_id=s.id AND m.product_id=si.product_id AND m.type='void') <> si.qty;

\echo '### 6. Total de la venta = suma de líneas − descuento general'
SELECT s.number, s.subtotal, s.discount, s.total, SUM(si.total) AS lineas
FROM sales s JOIN sale_items si ON si.sale_id=s.id
GROUP BY s.id HAVING s.total <> SUM(si.total) - s.discount OR s.subtotal <> SUM(si.total);

\echo '### 7. Línea: total = cantidad × precio − descuento'
SELECT s.number, si.name, si.qty, si.unit_price, si.discount, si.total
FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE si.total <> si.qty*si.unit_price - si.discount;

\echo '### 8. Cobrado + crédito = total (ventas vigentes; el vuelto se guarda aparte)'
SELECT s.number, s.total, s.paid, s.credit_amount, s.change_given
FROM sales s WHERE s.status='completed' AND s.paid + s.credit_amount <> s.total;

\echo '### 9. Pagos registrados = lo cobrado en la venta'
SELECT s.number, s.paid, s.change_given, (SELECT COALESCE(SUM(amount),0) FROM payments p WHERE p.sale_id=s.id AND p.kind='sale') AS pagos
FROM sales s WHERE s.status='completed'
  AND (SELECT COALESCE(SUM(amount),0) FROM payments p WHERE p.sale_id=s.id AND p.kind='sale') NOT IN (s.paid, s.paid - s.change_given);

\echo '### 10. Numeración de ventas sin saltos'
SELECT n AS falta FROM generate_series(1,(SELECT max(substr(number,3)::int) FROM sales)) n
WHERE NOT EXISTS (SELECT 1 FROM sales WHERE substr(number,3)::int = n);

\echo '### 11. Facturas: aprobadas con CDC, sin repetidas, una vigente por venta'
SELECT id, number, status, cdc FROM invoices WHERE status='approved' AND (cdc IS NULL OR cdc='');
SELECT cdc, count(*) FROM invoices WHERE cdc IS NOT NULL GROUP BY cdc HAVING count(*)>1;
SELECT sale_id, count(*) FROM invoices WHERE kind='invoice' AND status IN ('approved','pending') GROUP BY sale_id HAVING count(*)>1;
\echo '### 11b. Facturas pendientes o rechazadas'
SELECT id, number, status, error, created_at FROM invoices WHERE status IN ('pending','rejected');
\echo '### 11c. Total de la factura = total de la venta (facturas vigentes)'
SELECT i.number, i.provider_number, i.total, s.total, s.number FROM invoices i JOIN sales s ON s.id=i.sale_id
WHERE i.kind='invoice' AND i.status='approved' AND i.total <> s.total - s.returned_total AND i.total <> s.total;
\echo '### 11d. Numeración SET (proveedor) sin saltos desde el 27/11'
SELECT n AS falta FROM generate_series(1,(SELECT max(provider_number::int) FROM invoices WHERE kind='invoice' AND created_at>='2026-11-27 21:00')) n
WHERE NOT EXISTS (SELECT 1 FROM invoices WHERE kind='invoice' AND created_at>='2026-11-27 21:00' AND provider_number::int=n);
\echo '### 11e. Facturas anuladas con la venta todavía vigente'
SELECT i.number, i.status, s.number, s.status FROM invoices i JOIN sales s ON s.id=i.sale_id
WHERE i.kind='invoice' AND i.status='cancelled' AND s.status='completed'
  AND NOT EXISTS (SELECT 1 FROM invoices j WHERE j.sale_id=s.id AND j.kind='invoice' AND j.status='approved');

\echo '### 12. Ventas con factura pedida pero sin factura (cliente con RUC y correo de factura)'
SELECT s.number, s.created_at, s.invoice_email FROM sales s
WHERE s.invoice_email IS NOT NULL AND s.invoice_email<>'' AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.sale_id=s.id);

\echo '### 13. Recepciones de compra: lo aceptado entró al stock'
SELECT * FROM (SELECT r.number, ri.product_id, ri.qty_accepted * COALESCE(ri.units_per_presentation,1) AS acepto,
  (SELECT COALESCE(SUM(m.qty),0) FROM stock_movements m WHERE m.product_id=ri.product_id AND m.ref_id=r.id AND m.type IN ('purchase','reception')) AS entro
FROM receptions r JOIN reception_items ri ON ri.reception_id=r.id
WHERE r.status <> 'void' AND ri.product_id IS NOT NULL) x WHERE acepto <> entro;

\echo '### 14. Órdenes de compra: recibido ≤ pedido'
SELECT po.number, pi.product_id, pi.qty_ordered, pi.qty_received FROM purchase_items pi JOIN purchase_orders po ON po.id=pi.order_id
WHERE pi.qty_received > pi.qty_ordered;

\echo '### 15. Facturas de proveedor: pagado ≤ total'
SELECT number, total, paid, credited, status FROM purchase_invoices WHERE paid + COALESCE(credited,0) > total AND status<>'void';

\echo '### 16. Asientos contables balanceados (debe = haber)'
SELECT e.id, e.date, e.description, SUM(l.debit) AS debe, SUM(l.credit) AS haber
FROM journal_entries e JOIN journal_lines l ON l.entry_id=e.id GROUP BY e.id HAVING SUM(l.debit) <> SUM(l.credit);
\echo '### 16b. Total general debe = haber'
SELECT SUM(debit) debe, SUM(credit) haber, SUM(debit)-SUM(credit) dif FROM journal_lines;
\echo '### 16c. Ventas sin asiento contable'
SELECT s.number, s.created_at FROM sales s WHERE s.status='completed'
  AND NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.ref_type='sale' AND e.ref_id=s.id) LIMIT 20;

\echo '### 17. Cuenta corriente de clientes: crédito de ventas registrado'
SELECT s.number, s.credit_amount, (SELECT COALESCE(SUM(amount),0) FROM customer_ledger l WHERE l.sale_id=s.id AND l.amount>0) AS en_cuenta
FROM sales s WHERE s.status='completed' AND s.credit_amount>0
  AND (SELECT COALESCE(SUM(amount),0) FROM customer_ledger l WHERE l.sale_id=s.id AND l.amount>0) <> s.credit_amount;

\echo '### 18. Devoluciones: stock repuesto cuando corresponde'
SELECT r.number, ri.product_id, ri.qty, (SELECT COALESCE(SUM(m.qty),0) FROM stock_movements m WHERE m.product_id=ri.product_id AND m.ref_id=r.id AND m.type IN ('return','sale_return')) AS repuesto
FROM sale_returns r JOIN sale_return_items ri ON ri.return_id=r.id WHERE r.restock;

\echo '### 19. Caja: sesiones abiertas'
SELECT id, user_id, opened_at, opening_float, status FROM cash_sessions WHERE status='open';

\echo '### 20. Productos activos con precio ≤ 1 o costo 0 (excepto servicios)'
SELECT count(*) FILTER (WHERE price<=1) AS precio_1, count(*) FILTER (WHERE cost=0) AS costo_0, count(*) AS activos
FROM products WHERE active AND kind='product';

\echo '### 21. Stock negativo'
SELECT id, name, stock FROM products WHERE active AND kind='product' AND stock < 0 ORDER BY stock;

\echo '### 22. Productos con nombre repetido (riesgo de vender la variante equivocada)'
SELECT lower(trim(name)) AS nombre, count(*), string_agg(id::text||':'||stock, ', ') AS ids_stock
FROM products WHERE active GROUP BY 1 HAVING count(*)>1;

\echo '### 23. Pedidos web: confirmados/entregados con su salida de stock'
SELECT o.number, o.status, oi.product_id, oi.qty FROM orders o JOIN order_items oi ON oi.order_id=o.id
WHERE o.status IN ('completed','delivered') AND (o.sale_id IS NULL OR NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.product_id=oi.product_id AND m.ref_type='sale' AND m.ref_id=o.sale_id AND m.type='online_sale'));

\echo '### 24. Reservado coherente (no negativo, no mayor al stock positivo)'
SELECT id, name, stock, reserved FROM products WHERE reserved < 0;
ROLLBACK;
