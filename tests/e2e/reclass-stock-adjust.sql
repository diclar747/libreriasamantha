-- Corrección contable (15/12/2026, autorizada por el dueño): la mercadería cargada con «Ajustar stock»
-- (motivos «Nuevo», «Físico», «compra», «Inicio»…) se había registrado como ganancia en 5.1.02 Ajustes de inventario.
-- Se reclasifica a 3.1.01 Capital: las cargas (haber) y también las correcciones de esas cargas (debe).
-- Quedan como pérdida de inventario solo los faltantes de un «Conteo físico» que bajó el stock.
-- Un asiento por cada fecha original, así cada período queda bien. No se borra nada; si ya existen, no hace nada.
BEGIN;
WITH g AS (
  SELECT e.date,
    SUM(l.credit) AS carga,
    SUM(CASE WHEN e.description NOT ILIKE '%conteo f_sico%' THEN l.debit ELSE 0 END) AS correccion
  FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
  WHERE a.code = '5.1.02' AND e.ref_type = 'stock_adjustment'
    AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.ref_type = 'stock_reclass')
  GROUP BY e.date
  HAVING SUM(l.credit) > 0 OR SUM(CASE WHEN e.description NOT ILIKE '%conteo f_sico%' THEN l.debit ELSE 0 END) > 0
), ins AS (
  INSERT INTO journal_entries (description, ref_type, user_id, date)
  SELECT 'Corrección: mercadería cargada con Ajustar stock no es ganancia (pasa a Capital)', 'stock_reclass', 3, date FROM g
  RETURNING id, date
)
INSERT INTO journal_lines (entry_id, account_id, debit, credit)
SELECT ins.id, (SELECT id FROM accounts WHERE code = '5.1.02'), g.carga, g.correccion FROM ins JOIN g USING (date)
UNION ALL
SELECT ins.id, (SELECT id FROM accounts WHERE code = '3.1.01'), g.correccion, g.carga FROM ins JOIN g USING (date);
SELECT count(DISTINCT e.id) AS asientos, SUM(l.debit) FILTER (WHERE a.code = '5.1.02') AS cargas_a_capital, SUM(l.credit) FILTER (WHERE a.code = '5.1.02') AS correcciones_a_capital
  FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.id = l.account_id WHERE e.ref_type = 'stock_reclass';
SELECT SUM(debit) - SUM(credit) AS diferencia_debe_haber FROM journal_lines;
COMMIT;
