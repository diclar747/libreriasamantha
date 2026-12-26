# Pruebas de uso real (end-to-end)

Se ejecutan **siempre contra una copia aislada** de la base de producción (nunca contra producción):

```bash
./testenv.sh                      # copia de la DB + API temporal en :3099 (claves de fábrica solo en la copia)
docker run -d --name libsam-vite --network host \
  -v $PWD/../../web/src:/app/web/src -v $PWD/../../web/public:/app/web/public -v $PWD/../../web/index.html:/app/web/index.html \
  -v $PWD/vite.test.config.ts:/app/web/vite.test.config.ts <imagen-de-la-app> sh -c 'cd /app/web && /app/node_modules/.bin/vite --config vite.test.config.ts'
ln -s <ruta>/node_modules pw/node_modules   # Playwright 1.55 + chromium 1187 (ver executablePath en los scripts)
node crawl.mjs                    # todas las pantallas y pestañas: errores JS/HTTP y desbordes
node fuzz-get.mjs                 # GET de todas las rutas con filtros vacíos/inválidos: ningún 500 (get-routes.txt: grep de `.get('` en server/src)
node formfuzz.mjs                 # abre y envía todos los formularios "Nuevo…"
node pos-cobro-e2e.mjs            # cobro con factura: señal lenta/cortada, doble toque, app cerrada (sin duplicar)
node store-e2e.mjs <foto.jpg>    # imprime «pedidos: retiro contraentrega transferencia»
node orders-e2e.mjs <retiro> <contraentrega> <transferencia>
node pos-e2e.mjs / purch-e2e.mjs / money-api.mjs / roles-e2e.mjs / acct-e2e.mjs
node ui-uso.mjs <dir> <foto.jpg>  # producto con foto de 10 MB y montos tecleados dígito a dígito
node product-edit-e2e.mjs <foto>  # editar precio/costo y tocar fotos o cerrar sin querer: nada se pierde
node pos-catalog-e2e.mjs           # catálogo del POS a toda altura, miniaturas y suspendidas en ventana
node pos-layout-e2e.mjs            # POS ordenado en 6 tamaños: hasta 4 columnas y controles del carrito en una fila
node pos-dia-caja-e2e.mjs          # un día de caja en el iPad: 8 ventas seguidas (ticket y factura), stock exacto, Ventas/Facturación y sin señal
node product-dup-e2e.mjs           # nombre de producto repetido: avisa antes de crear o renombrar
node reports-layout-e2e.mjs        # Reportes ordenados: selector arriba, Columnas flotante sin cortarse, los 22 reportes en PC/iPad/celular
node sales-panel-e2e.mjs           # detalle de venta en panel a la derecha: posición, contenido, cierre, Devolución encima e impresión
node fake-winsap.mjs &              # Winsap simulado en :3098 (dejarlo corriendo antes de testenv.sh); la copia nunca habla con el Winsap real
node whatsapp-e2e.mjs              # conexión, avisos, mensajes firmados, estados, fallas, ritmo y permisos de WhatsApp
node whatsapp-ui-e2e.mjs [pc|movil|tienda]  # tablero, chat, conexión y confirmación de compra que abre WhatsApp
psql ... -f audit.sql              # auditoría solo lectura: stock = movimientos, ventas = cobros, facturas, contabilidad (0 filas = OK)
```

**WhatsApp con QR propio** (`walink-e2e.mjs`): `WA_FAKE=/e2e/fake-wa.mjs bash testenv.sh` y después `node walink-e2e.mjs`. La conexión es simulada; la copia nunca usa la sesión real. `whatsapp-ui-e2e.mjs pc` también la necesita.
