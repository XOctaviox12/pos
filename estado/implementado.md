# Trabajo implementado

Última actualización: 6 de diciembre de 2026.

## Devoluciones parciales de ventas · primera implementación

- Se añadió `supabase/migrations/20261229000000_partial_sale_returns.sql`: partidas devueltas append-only, control acumulado para no devolver más cantidad que la vendida, snapshot de precisión, prorrateo de impuestos y asignación del importe entre los medios de pago originales.
- El inventario recibe de vuelta únicamente los artículos con movimientos de stock originales. El efectivo se registra como egreso en caja abierta; los importes de tarjeta/transferencia quedan claramente pendientes hasta confirmar una referencia externa.
- El historial ahora captura partidas/cantidades/motivo, presenta devoluciones y estado neto, y permite confirmar reembolsos externos. Reportes netean ventas, pagos, unidades y costo de ventas por las devoluciones registradas.
- Venta ligada a comanda: el estado de pago de la comanda cambia a reembolsado cuando la venta queda devuelta por completo.
- Verificación local: Prettier y `npm run build` pasaron antes del último ajuste visual; ejecutar una última compilación. La migración no fue aplicada en Supabase y el ciclo de reembolso externo no usa pasarela integrada.

## Entregas parciales de traspasos entre sucursales

- Se añadió `supabase/migrations/20261228000000_partial_inventory_transfer_receipts.sql` con tabla de recibos por entrega, clave idempotente, estado `partially_received`, cierre de faltantes/daños con motivo y RPC que acredita cada entrega en el ledger y recalcula costo promedio.
- Al cancelar un traspaso parcial, el RPC devuelve a origen únicamente el saldo aún no recibido; las cantidades que ya llegaron y los faltantes cerrados no se duplican.
- Las RPC nuevas validan el permiso y la sucursal activa antes de tomar el bloqueo de la transferencia; una sucursal ajena no puede bloquear transferencias fuera de su alcance.
- Inventario permite registrar varias entregas, cerrar un faltante con razón, consultar recibos recientes y cancelar desde origen mientras quede saldo en tránsito. La firma antigua de recepción se elimina y la UI usa la firma nueva con ID por recibo.
- Cliente actualizado en `src/app/features/inventory/inventory.service.ts`, `inventory.page.ts` y `inventory.page.html`.
- Verificación local: Prettier y `npm run build` pasaron. La migración no está validada ni aplicada en Supabase; debe ejecutarse después de `20261225` y probar permisos, idempotencia, costo y concurrencia.
- Revisión estática adicional: acoté el fallback de esquema opcional de órdenes para no ocultar errores de permisos y adelanté la autorización de traspasos antes del `FOR UPDATE`. SQL sigue pendiente de ejecución en servidor.

## Órdenes de compra y recepción parcial

- Se añadió `supabase/migrations/20261227000000_purchase_orders.sql`: órdenes por sucursal y proveedor, partidas con snapshots de producto/costo, envío de borradores, recepciones parciales y cancelación con razón/auditoría.
- Las recepciones de una orden delegan el movimiento de inventario al RPC `receive_purchase`, conservando ledger y costo ponderado ya existentes. La orden bloquea cantidades superiores al saldo pendiente y permite repetir de forma idempotente la misma recepción.
- La pantalla de compras crea borradores, los envía, consulta las últimas 50 órdenes, recibe cantidades parciales y cancela órdenes aún abiertas. El flujo previo de recepción directa y catálogo de proveedores permanece disponible.
- Los borradores se pueden reabrir para editar sus partidas, proveedor, nota y fecha estimada. El ID de orden se conserva ante un error de red para que reintentar la misma captura sea idempotente.
- Si la migración 20261227 aún no está instalada, la página detecta que falta el esquema de órdenes y mantiene accesible la recepción directa en vez de fallar la carga completa de compras.
- Archivos cliente: `src/app/features/purchases/purchases.service.ts`, `purchases.page.ts`, `purchases.page.html`.
- Verificación local: `npm run build` terminó correctamente. Prettier se ejecutó en los tres archivos de cliente. SQL todavía no se ha ejecutado contra Supabase; aplicar después de `20261226` y verificar allí.
- Tras añadir la edición de borradores y el reintento estable, Prettier volvió a pasar y `npm run build` volvió a terminar correctamente. Persisten las advertencias generales de Browserslist y presupuestos SCSS.
- La carga de compras fue protegida frente al esquema opcional con manejo de tabla ausente; Prettier y `npm run build` volvieron a pasar. Las advertencias de navegador y presupuestos SCSS siguen presentes.

Este documento describe lo que existe ahora en el checkout. El usuario confirmó que aplicó migraciones hasta `20261214` en Supabase; las migraciones posteriores del repositorio aún no están confirmadas ni verificadas desde este entorno.

## Base existente del proyecto

- Aplicación Angular/Ionic standalone, con Capacitor y envoltorio Electron ya presentes en el repositorio.
- Cliente Supabase, inicio/cierre de sesión, guard de autenticación, membresías y permisos por rol.
- Esquema base de organizaciones, sucursales, membresías, auditoría, dispositivos, permisos y directorio de PIN en `supabase/migrations/`.
- Reglas RLS existentes para separar organizaciones y sucursales.
- El rol `waiter` ya estaba permitido por una migración; ahora también está incluido en el tipo `Role` de Angular.

## Shell de negocio y sucursal

Archivos principales: `src/app/core/auth/auth.service.ts`, `src/app/home/`.

- Después de autenticar, la app carga las organizaciones, sucursales visibles por RLS y permisos.
- Permite seleccionar negocio y sucursal activa; guarda la selección localmente por usuario.
- Los permisos de la interfaz se evalúan contra la sucursal seleccionada y el negocio activo.
- El inicio muestra giro, zona horaria, módulos configurados y accesos administrativos disponibles.
- Las páginas de sucursales, equipo y bitácora tienen rutas con guard de permiso.

## Administración de sucursales

Archivos: `src/app/features/branches/` y ruta `/branches`.

- Lista las sucursales activas del negocio seleccionado.
- Permite crear, editar y desactivar una sucursal con borrado lógico.
- Captura nombre, giro, dirección, teléfono, zona horaria, IVA, horario y textos del ticket.
- Guarda dirección, teléfono, moneda MXN, IVA en puntos base, horario y textos de ticket dentro de `branches.settings`.
- Carga `business_types` y toma de ahí los módulos predeterminados de cada giro.
- La ruta requiere `branches.manage`; las políticas existentes de RLS limitan escrituras a owner/admin.

Migración nueva: `supabase/migrations/20261206000000_branch_management.sql`.

- Añade `save_branch` y `deactivate_branch`.
- El cambio de sucursal y su evento de auditoría quedan dentro de la misma transacción de Postgres.
- Las funciones son `security invoker`, usan las políticas RLS existentes y solo se conceden a `authenticated`.

## Administración del equipo

Archivos: `src/app/features/staff/` y ruta `/team`.

- Lista membresías del negocio con correo, rol y alcance de sucursal.
- Permite asignar una cuenta Supabase ya registrada, cambiar su rol/sucursal y retirar una asignación.
- Roles mostrados: owner, admin, manager, cashier, waiter y kitchen. El alcance puede ser una sucursal o todo el negocio.
- Owner es asignable únicamente por otro owner. La lógica impide retirar o degradar al último owner y bloquea la edición/eliminación de la propia asignación.
- Al retirar la última membresía de una persona en el negocio también se elimina su registro de PIN asociado a ese negocio.
- No crea/invita cuentas nuevas; el correo debe pertenecer a una cuenta que ya existe.

Migración nueva: `supabase/migrations/20261207000000_staff_management.sql`.

- Añade RPCs `organization_staff`, `save_org_membership` y `remove_org_membership`.
- La búsqueda por correo se ejecuta solo después de validar owner/admin y queda limitada al negocio indicado.
- Los cambios de membresía y su auditoría ocurren atómicamente.
- La consulta de equipo devuelve correos solo a owner/admin de esa organización.

## Catálogo inicial (Sprint 3)

Archivos: `src/app/features/catalog/` y ruta `/catalog`.

- Ruta protegida con `catalog.manage` y acceso desde el inicio para perfiles con permiso.
- Maneja categorías y productos compartidos por negocio; el precio y costo se guardan por sucursal.
- Los formularios convierten importes MXN a centavos enteros antes de guardarlos. La precisión de cantidad se limita a 0–3 decimales.
- Búsqueda por nombre, SKU, código de barras y categoría.
- Importa CSV con columnas obligatorias `name` y `price`; acepta opcionalmente `sku`, `barcode`, `category`, `unit` y `description`. Admite comillas CSV y comillas escapadas.
- Desactivar producto/categoría es borrado lógico. La pantalla impide desactivar una categoría mientras tenga productos asignados.
- `catalog.local-store.ts` persiste filas y outbox en IndexedDB, primero localmente. Reintenta al cargar el catálogo, con el botón Sincronizar y al volver el evento `online`.
- En escritorio, `CatalogLocalStore` detecta `window.posBridge.catalog` y usa SQLite mediante IPC de Electron; web y móvil conservan IndexedDB.
- `electron/localdb.js` crea las tablas locales del catálogo con una migración SQLite versionada (versión 1), separada de las tablas del prototipo de ventas. Escrituras de producto/precio/outbox y desactivaciones se hacen en transacciones.
- El preload expone operaciones específicas del catálogo y no la conexión SQL. La sincronización existente sigue usando el mismo contrato de outbox y el adaptador web no cambia.
- La sincronización usa `updated_at` como versión; las RPCs devuelven conflicto si cambió el servidor, y el pull posterior reemplaza el registro local con el remoto.
- La migración registra cambios de categoría, producto y precio con triggers; producto y precio se actualizan en una misma RPC transaccional.
- Incluye sección de impuestos por negocio en el catálogo: consulta, alta, edición y desactivación lógica de tasas entre 0% y 100%, con precisión de 0.01% y opción de indicar si la tasa ya está incluida en el precio.
- `20261215000000_product_taxes_checkout.sql` agrega asignación de una tasa por producto y cálculo fiscal en `complete_sale_v5`. El cliente conserva versiones de tasa y asignación en la venta offline; el servidor rechaza el cobro si cambiaron antes de sincronizar. Requiere aplicar esta migración después de `20261214`; no se confirmó su aplicación remota.

Migración nueva: `supabase/migrations/20261209000000_catalog_core.sql`.

- Crea `categories`, `products`, `branch_prices` y `taxes`, con dinero en centavos, unicidad de SKU/código, relaciones compuestas para mantener aislamiento por organización y políticas RLS.
- Añade funciones de control de versión: `save_catalog_category`, `deactivate_catalog_category`, `save_catalog_product` y `deactivate_catalog_product`.
- `can_manage_catalog` deriva el permiso de la membresía y la tabla `permissions`; las escrituras de precio también verifican el acceso a la sucursal.

## Primer flujo de venta y cobro

Archivos: `src/app/features/sales/`, ruta `/sales`, acceso desde el inicio.

- La pantalla carga productos activos y precios de la sucursal, permite buscarlos y agregarlos a un carrito con cantidades según precisión configurada.
- F2 enfoca la búsqueda cuando el usuario no está editando otro campo. Enter agrega un código de barras/SKU único y exacto; también agrega el producto si el texto deja un solo resultado. Los códigos duplicados no se agregan para evitar cobrar el artículo equivocado.
- Calcula subtotales en centavos y registra efectivo, tarjeta o transferencia; efectivo admite importe recibido y muestra el cambio.
- El cierre genera un UUID reutilizable si el intento falla y llama al checkout del servidor. El servidor valida permiso/sucursal, disponibilidad, precio y precisión de cantidad, recalcula importes/impuestos y crea venta, líneas con snapshot, pago y auditoría en una sola transacción.
- La migración `20261224000000_split_payments.sql` añade `complete_sale_v6`, quita la restricción de un solo pago y guarda entre dos y tres métodos por venta. La UI exige importes positivos exactos que sumen el total y permite efectivo, tarjeta y transferencia; reportes/historial ya agrupan pagos desde `sale_payments`. El pago dividido requiere conexión y debe reintentarse con el mismo folio si se pierde la respuesta; el modo offline sigue admitiendo un método.
- Al anular una venta dividida, `void_sale` registra el egreso por la porción en efectivo; los reembolsos de tarjeta/transferencia aún requieren ejecución manual con el proveedor. Las ventas y sus líneas/pagos solo tienen lectura directa por RLS; la escritura se concede mediante funciones transaccionales.
- La venta se persiste primero en `SalesLocalStore`, con cabecera/partidas/outbox en SQLite para Electron y en IndexedDB para web. Al recuperar conexión reintenta automáticamente y conserva historial/estado local por sucursal.
- Si el precio o el producto cambió desde la última descarga, la venta local pasa a conflicto y no se confirma silenciosamente. La pantalla explica el conflicto y permite descartar el borrador local con confirmación explícita.

Migración nueva: `supabase/migrations/20261210000000_sales_checkout.sql`.

- Crea `sales`, `sale_items` y `sale_payments`, con importes enteros en centavos, cantidades en milésimas, snapshots y acceso de lectura por sucursal.
- Añade `complete_sale`, que registra de forma atómica la venta, el pago y auditoría, con control de UUID para reintentos secuenciales.

Migración incremental: `supabase/migrations/20261211000000_sales_price_version.sql` (aplicación confirmada por el usuario; validación directa pendiente).

- Añade `complete_sale_v2`, que valida sucursal/permisos y compara `updated_at` de producto y precio, manteniendo bloqueadas esas versiones hasta confirmar la venta.
- El usuario confirmó que aplicó migraciones hasta `20261214`; no se inspeccionó directamente el historial remoto ni se probaron los RPCs.

Migración incremental: `supabase/migrations/20261224000000_split_payments.sql`.

- Elimina el índice de pago único y agrega `complete_sale_v6`; valida de dos a tres métodos distintos, cantidades enteras positivas y suma exacta al total recalculado por el checkout fiscal existente.
- Actualiza `void_sale` para devolver a caja solo el componente de efectivo, conservando los otros métodos en auditoría. Aún no aplicada ni validada en Supabase; SQL, reintentos, arqueo y anulación mixta requieren verificación real.

## Inventario base por sucursal

Archivos: `src/app/features/inventory/` y ruta `/inventory`.

- El inventario se habilita por producto y sucursal; las existencias se derivan de un ledger append-only en milésimas.
- La pantalla muestra saldos y 30 movimientos recientes, permite entradas, mermas, ajustes firmados y conteos físicos; todos registran motivo opcional y auditoría.
- Los movimientos manuales se autorizan por `inventory.manage`, se validan contra precisión de cantidad y usan UUID de idempotencia para reintentos.
- Las ventas descuentan automáticamente las existencias de los productos habilitados y aceptan stock negativo, que se muestra como alerta visual.
- Las existencias y movimientos usan RLS por sucursal; los cambios no son offline todavía.

Migración incremental: `supabase/migrations/20261212000000_inventory_ledger.sql` (aplicación confirmada por el usuario; validación directa pendiente).

`supabase/migrations/20261225000000_branch_inventory_transfers.sql` añade transferencias entre sucursales con estados en tránsito, recibida, recibida con diferencias y cancelada. Al enviar bloquea producto, verifica stock suficiente, precisión y seguimiento en ambos locales, descuenta el origen y registra auditoría; al recibir captura cantidades por artículo, acredita solo lo realmente recibido, exige motivo para faltantes/daños y recalcula el costo promedio con esa cantidad. Registra el valor faltante estimado al costo snapshot del envío; al cancelar antes de recibir devuelve la cantidad al origen con motivo. La UI de inventario permite seleccionar artículos, cantidades y destino, consultar hasta 50 traspasos recientes, revisar la recepción y cancelar. Los traspasos requieren red.

El cambio de costo de una sucursal preserva `branch_prices.updated_at` cuando el precio de venta no cambió, evitando invalidar carritos/comandas por una actualización de costo promedio. La migración aún no está aplicada ni probada contra PostgreSQL real.

- Añade `branch_inventory_settings`, `inventory_movements`, la vista `inventory_balances`, RPCs de seguimiento/ajuste y `complete_sale_v3` para combinar venta e inventario transaccionalmente.
- Depende de `20261211000000_sales_price_version.sql`; falta probar la función remota y RLS.

Migración posterior `20261218000000_inventory_minimums.sql`: agrega mínimo por producto y sucursal, extiende `inventory_balances` con el umbral/indicador bajo mínimo y añade RPC de escritura con permiso `inventory.manage` y auditoría. La pantalla `/inventory` permite configurarlo (incluido eliminarlo) y muestra un aviso y estado visual cuando las existencias caen por debajo. Esta migración requiere aplicarse después de la última versión confirmada `20261214`; no se ha validado contra Supabase.

## Turnos de caja y arqueo

Archivos: `src/app/features/cash/`, ruta `/cash`, acceso desde el inicio y enlace desde ventas.

- Permite abrir un turno por sucursal con fondo inicial, registrar entradas/retiros con motivo, consultar movimientos manuales y cerrar con efectivo contado.
- El esperado que presenta la pantalla suma fondo inicial, ventas en efectivo confirmadas y movimientos manuales; el cierre vuelve a calcularlo en el servidor y registra monto esperado, contado y diferencia en auditoría.
- Las ventas se vinculan al turno activo en `complete_sale_v4`. Si el turno se cierra, reintentos de una venta ya confirmada siguen siendo idempotentes; la pantalla bloquea el cierre si este dispositivo tiene ventas locales aún no confirmadas.
- El turno activo se guarda localmente para asociar ventas offline; apertura, movimientos y cierre requieren conexión. En modo offline no se permite un cierre ni movimientos manuales.
- Electron local SQLite añade versión 3 para guardar `cash_session_id` en ventas en cola. IndexedDB sube a versión 2 sin cambiar tiendas existentes.

Migración incremental: `supabase/migrations/20261213000000_cash_sessions.sql` (aplicación confirmada por el usuario; validación directa pendiente).

- Crea sesiones y movimientos de caja con RLS de lectura por sucursal, apertura única por sucursal, RPCs auditadas e integración de venta `complete_sale_v4` sobre la migración previa `complete_sale_v3`.
- Depende de `20261211000000_sales_price_version.sql` y `20261212000000_inventory_ledger.sql`; falta validar contra Postgres real.
- El bloqueo de ventas locales pendientes al cerrar solo conoce el almacenamiento del dispositivo que ejecuta el cierre. Un dispositivo distinto que permanezca desconectado podría conservar ventas pendientes para ese turno; sincronización multi-dispositivo y política operativa de cierre necesitan validación adicional.

## Recepción básica de compras

Archivos: `src/app/features/purchases/`, ruta `/purchases`, acceso desde inicio mediante `purchases.manage`.

- Permite capturar proveedor como texto, nota, productos cuyo inventario esté habilitado, cantidades y costo unitario; muestra el total y las recepciones recientes.
- El RPC valida sucursal, permiso, producto, precisión, costo/cantidad e idempotencia de la solicitud; registra cabecera, partidas, evento de auditoría y entradas al ledger de inventario dentro de la misma transacción.
- Esta entrega no mantiene un catálogo separado de proveedores ni maneja órdenes abiertas, pagos, cuentas por pagar, devoluciones o actualización automática del costo vigente del producto.

Migración `20261219000000_supplier_catalog.sql`: añade catálogo de proveedores compartido por negocio, con nombre único activo, RFC, teléfono, correo, notas y desactivación lógica. Sus RPCs exigen `purchases.manage` en una sucursal y registran auditoría; la política de lectura limita las filas a miembros con permiso de compras. La recepción permite elegir un proveedor del catálogo y conserva el nombre en el snapshot histórico; permite editar/desactivar proveedores. Cuando el esquema remoto aún no tiene `suppliers`, la pantalla mantiene la captura manual.

Migración incremental: `supabase/migrations/20261214000000_purchase_receiving.sql` (aplicación confirmada por el usuario; validación directa pendiente).

- Depende de las migraciones `20261212` de inventario y `20261213` de caja; falta probar la función y las entradas del ledger en Postgres real.

## Reporte de ventas

Archivos: `src/app/features/reports/`, ruta `/reports`, enlace desde inicio para `reports.view`.

- Permite consultar ventas completadas entre dos fechas, total vendido, número de ventas, ticket promedio, agrupación por medio de pago y cantidades/importe agrupados por nombre de producto.
- Lee tablas existentes bajo RLS y pagina las cabeceras; las partidas y pagos se consultan por lotes para no enviar listas excesivas de UUID.
- Exporta el reporte a CSV con BOM UTF-8 para facilitar la apertura en Excel.
- El rango se convierte usando la zona horaria local del dispositivo. Todavía no adopta la zona horaria configurada para la sucursal ni incluye impuestos separados, cancelaciones, márgenes o comparativos.

## Perfil temporal para inicio offline

Archivo: `src/app/core/auth/auth.service.ts`.

- Guarda en `localStorage` una copia identificada por usuario de membresías, organizaciones, sucursales y permisos después de una carga correcta.
- Si Supabase no responde al iniciar, permite restaurar esa copia durante un máximo de 24 horas y muestra el estado offline en inicio. Si vence o el usuario cierra sesión, la copia se invalida/elimina.
- La contraseña/sesión no se copia a esta caché. Las operaciones de escritura siguen necesitando sesión y validación del servidor.
- La caché está en almacenamiento local del navegador sin cifrado de aplicación; no se ha validado revocación de permisos mientras el equipo permanece desconectado.

## PIN personal y recibos

- `src/app/features/security/` agrega `/pin`: cada usuario autenticado puede establecer su propio PIN de 4 a 12 dígitos. Se deriva PBKDF2-SHA-256 con 310,000 iteraciones y sal aleatoria de 128 bits en el cliente; solo hash/sal/iteraciones pasan al RPC ya existente `set_user_pin`, que audita el cambio.
- `src/app/features/sales-history/` agrega `/sales-history` para consultar hasta 200 ventas por periodo con partidas y pagos, y genera un recibo imprimible desde el navegador.
- No se implementó inicio/cambio de cajero por PIN ni enrolamiento de PIN de otros miembros. La reimpresión térmica ESC/POS existe en Electron; la impresión Bluetooth móvil y pruebas con hardware siguen pendientes.

### Límite de plataforma del almacenamiento local

La persistencia del catálogo/ventas en Electron usa `better-sqlite3` por IPC; Android/iOS usan el plugin `@capacitor-community/sqlite`; web usa IndexedDB. Está pendiente implementar SQLite WASM/OPFS para web. El build Android confirma compilación, pero no sustituye la prueba de uso persistente y sincronización en un dispositivo.

## Bitácora de auditoría

Archivos: `src/app/features/audit/` y ruta `/audit`.

- El inicio enlaza la bitácora a quienes tienen `audit.view`.
- Muestra actor, acción, entidad, sucursal, fecha/hora y un resumen de detalles permitidos.
- Consulta 50 eventos por página y usa cursor compuesto por fecha e ID para paginar.
- Presenta fecha en la zona horaria de la sucursal; para eventos de negocio usa la sucursal activa como referencia.
- Los eventos cubiertos por las migraciones nuevas incluyen alta/edición/desactivación de sucursales y cambios de membresía. La base ya registraba algunos eventos de PIN y administración de negocio.

Migración nueva: `supabase/migrations/20261208000000_audit_read.sql`.

- Añade `organization_audit_log`, un RPC de lectura limitado a owner/admin del negocio y con máximo de 100 filas por llamada.
- Devuelve nombre/zona horaria de sucursal y correo del actor sin conceder acceso directo al esquema `auth.users`.

Migración incremental `20261216000000_audit_filters.sql`: añade filtros opcionales por sucursal, acción, actor, fechas y cursor compuesto. La pantalla ofrece esos filtros y exportación CSV. La función necesita esta migración; sin filtros el servicio recurre al RPC anterior.

## Costo histórico y utilidad bruta

`20261220000000_sale_cost_snapshots.sql` añade el costo unitario capturado a cada nueva partida, obtiene el costo configurado de la lista de precios de esa sucursal y guarda si el impuesto estaba incluido al momento del cobro. Las ventas históricas quedan sin costo snapshot; el reporte no reconstruye cifras que ya no existen.

`20261221000000_weighted_average_cost.sql` actualiza el costo vigente de la sucursal al recibir compras usando promedio ponderado por existencias positivas; si no hay saldo positivo o costo previo usa el costo de entrada. Registra el cambio en auditoría dentro de la transacción de recepción.

`/reports` diferencia total cobrado, venta antes de impuestos, impuestos, costo de ventas y utilidad bruta de las partidas con costo histórico. También valora existencias seguidas usando cantidad actual × costo configurado por sucursal, y marca productos sin costo. Permite consolidar las sucursales accesibles por RLS y compara ventas por sucursal; el inventario consolidado suma solo las existencias que RLS autoriza. El valor de inventario es una foto al costo vigente; la utilidad depende de que las recepciones hayan actualizado ese costo.

## Cancelación de ventas

La migración `20261217000000_sale_voids.sql` añade `sale_voids` append-only y el RPC `void_sale`, disponible a quien tiene `sales.cancel`. Conserva la venta y registra actor, motivo, importe y auditoría; revierte al ledger la cantidad que originalmente se descontó y genera una salida de efectivo en la caja abierta para reflejar el reembolso. El historial ahora presenta la acción a perfiles autorizados y exige motivo y confirmación.

Esta cancelación completa se limita a reembolso en efectivo: para pagos con tarjeta o transferencia la app deja constancia de la cancelación, pero no ejecuta la devolución del proveedor de pagos. También requiere caja abierta para cancelar una venta en efectivo. La migración aún no se aplicó ni se validó contra Supabase.

## Impresión de recibos

El historial admite ticket ESC/POS desde Electron a impresoras TCP (puerto configurable, predeterminado 9100) o impresoras compartidas de Windows. Incluye negocio/sucursal, folio, fecha, artículos, subtotal, impuestos, pagos, cambio y estado de cancelación; soporta rollos de 58 y 80 mm y no abre el cajón al reimprimir. La configuración se guarda localmente por sucursal y dispositivo. Web y móvil abren el diálogo de impresión del sistema. `electron/printer.js` filtra controles del texto y valida nombres compartidos. Falta validar modelos físicos y compatibilidad ESC/POS.

## Ventas en espera

La pantalla de ventas permite guardar varios carritos para retomarlos después, sin cobrar ni depender de Internet. Cada borrador se separa por negocio y sucursal y conserva partidas, cantidad, precio y versiones de producto e impuesto. Se guarda en IndexedDB web, SQLite móvil o SQLite de Electron; las migraciones locales crean el almacén sin eliminar ventas ni outbox existente. Al recuperar un borrador, el carrito activo se conserva como otro borrador. El borrador recuperado se actualiza al cambiar cantidades y se elimina después de que el cobro se confirma localmente/remotamente. El precio capturado permanece como snapshot y el checkout remoto sigue validando su versión antes de cobrar.

## Comandas y cocina

La migración `supabase/migrations/20261222000000_orders_kitchen.sql` crea comandas por organización y sucursal, partidas con snapshot de nombre/SKU/unidad/precio/impuesto, una clave estable para el checkout, bitácora append-only de eventos y RPCs `create_order` y `change_order_status`. Valida permisos y pertenencia al negocio/sucursal, disponibilidad y versión del precio/producto/impuesto, precisión de cantidad e idempotencia. La cocina avanza solo `Nueva → En preparación → Lista → Entregada`; cancelaciones requieren motivo y quedan tanto en `order_events` como en auditoría. Meseros solo pueden cancelar sus propias comandas mientras siguen nuevas; owner/admin/manager pueden cancelar comandas activas.

La misma migración permite editar partidas de una comanda nueva y no pagada mediante `edit_order`, con control optimista de revisión, motivo obligatorio y snapshots completos antes/después. La pantalla muestra el historial con actor, fecha, motivo y detalle. La migración `20261223000000_order_checkout.sql` conecta comanda y venta con clave estable e invoca el checkout fiscal/de inventario/caja existente dentro de una transacción; marca reembolsos cuando la venta enlazada se anula. El cobro actual admite un método por venta.

La cola `/orders` y `/kitchen` ahora tiene búsqueda local por folio, mesa, cliente o nota, y filtro por estado. La búsqueda opera sobre los últimos 100 pedidos recibidos del servidor; no equivale a búsqueda de historial completa ni paginación.

`/orders` captura pedidos en mesa, para llevar y entrega, notas por partida y generales, y muestra seguimiento reciente. `/kitchen` muestra solo comandas activas y actualiza cada 15 segundos. Las rutas y lecturas se limitan por permiso y sucursal. El envío es en línea. Las comandas nuevas se pueden editar con motivo, validación de `revision` para evitar sobrescrituras y snapshots completos antes/después en `order_events` y auditoría. El botón Historial muestra autor, fecha, transiciones, motivo y el JSON antes/después. Solo quien creó la comanda o un owner/admin/manager puede editar; una vez que cocina la inicia, sus partidas quedan bloqueadas.

La migración nueva `20261226000000_branch_order_search.sql` agrega `search_branch_orders`, con validación de membresía/sucursal/permisos, búsqueda literal por folio/mesa/cliente/notas, filtro de estado, conteo total y páginas de hasta 100 filas. La UI solicita 50 comandas por página y busca en el servidor; la respuesta trae sus partidas para evitar consultas separadas por lote. Incluye índice para ordenar por sucursal/fecha. Cocina conserva el filtro de comandas activas y la actualización periódica.

`supabase/migrations/20261223000000_order_checkout.sql` añade `complete_order_sale`, que transforma las partidas congeladas de una comanda en la entrada del checkout `complete_sale_v5`. En una transacción confirma versión/precio e impuesto, aplica el cálculo fiscal, asocia el turno de caja, registra pago y venta, descuenta existencias mediante el ledger y marca el pago de la comanda. La clave de venta se reserva al crear la comanda, así que reintentar no crea una segunda venta. `/orders` permite efectivo, tarjeta manual y transferencia a perfiles con `sales.create`; el pago en efectivo requiere turno abierto e importe suficiente. La cancelación de una venta ligada marca el pago de la comanda como reembolsado y añade evento/auditoría.

`20261224000000_split_payments.sql` agrega `complete_order_sale_v2` y el formulario para repartir el total de la comanda entre dos o tres métodos. La RPC enlaza los mismos snapshots de producto/impuesto con `complete_sale_v6`, y registra pago, orden y bitácora dentro de la misma transacción. Requiere conexión y migración aplicada; el cobro tradicional de una sola forma conserva su RPC previa.

## Correcciones reportadas al ejecutar migraciones

El 6 de diciembre de 2026 el usuario compartió errores de Supabase al correr `20261222`–`20261225`. Se simplificó `edit_order` en `20261222000000_orders_kitchen.sql`: el payload de actualización se construye en una variable antes del `UPDATE`, evitando que el editor vuelva a señalar el cierre de `jsonb_build_object` cerca de `where id=v_order.id`. Los errores `42P01` al compilar `complete_order_sale` y `complete_order_sale_v2` son consecuencia de que `20261222` falló antes de crear `public.orders`; hay que corregir y aplicar primero la migración completa `20261222`, y luego `20261223` y `20261224`.

También se hizo idempotente el reemplazo en `20261225000000_branch_inventory_transfers.sql` usando `DROP FUNCTION IF EXISTS public.receive_inventory_transfer(uuid,uuid)`, para que el archivo pueda continuar si esa firma anterior no existe y definir la función de recepción con tres argumentos. La versión actual de la app usa la firma de cinco argumentos de `20261228000000_partial_inventory_transfer_receipts.sql`; aplicar `20261225` sin `20261228` deja el cliente nuevo sin RPC compatible. El error compartido como `receive_inventory_transfer(uuid,uuid)` no coincide con una llamada de la app ni con las firmas que crean estas migraciones; falta el contexto SQL exacto para identificar qué sentencia lo produjo. Los cambios locales están listos para reintentar; no se han ejecutado contra Supabase ni se ha confirmado que las migraciones terminen correctamente.

## SQLite nativo móvil

`CatalogSqliteStore` y `SalesSqliteStore` usan `@capacitor-community/sqlite` en Android/iOS y conservan IndexedDB en web; Electron mantiene SQLite por IPC. `npx cap sync android` registró SQLite nativo y `android/gradlew.bat assembleDebug` terminó correctamente después de sincronizar los recursos web. Es una compilación de desarrollo; no se instaló ni probó en hardware.

## Configuración de producción

`src/environments/environment.prod.ts` ya tiene las propiedades que espera el cliente Supabase, pero contiene URL y clave de ejemplo. El archivo evita copiar credenciales del proyecto de desarrollo; se debe sustituir antes de un release.

## Verificaciones realizadas

- Último bloque (6 de diciembre de 2026): `npm run build` terminó con código 0 tras ampliar reportes multi-sucursal, utilidad/inventario, historial/impresión y compras/proveedores; ESLint dirigido a ventas, reportes, compras e inventario pasó; `node --check` de Electron y `git diff --check` pasaron (Git solo avisó conversiones LF/CRLF).
- `npx cap sync android` terminó y registró `@capacitor-community/sqlite@8.1.1` entre los plugins Android; `android/gradlew.bat assembleDebug` terminó con `BUILD SUCCESSFUL` después de copiar los recursos web actualizados, incluidos reportes multi-sucursal y tickets del sistema. No se instaló el APK en un dispositivo.
- No se ejecutaron pruebas SQL/pgTAP ni operaciones de venta, impuesto, auditoría, cancelación, alertas, costos, proveedores o reportes contra Supabase real. Las migraciones `20261215`–`20261221` están en el repo, aún no aplicadas según la confirmación disponible (hasta `20261214`).
- Comandas/edición/historial/cobro: `npm run build` terminó con código 0; ESLint dirigido a Orders/rutas/inicio, Prettier y `git diff --check` pasaron. El SCSS de Orders mide 3.92 KB; conserva el aviso del presupuesto de 2 KB y está debajo del error de 4 KB. Las migraciones `20261222` y `20261223` no se confirmaron ni ejecutaron en Supabase; edición, auditoría, RLS, checkout, impuestos y reembolso necesitan validación remota.
- Comandas: `npm run build` terminó correctamente (incluye ruta lazy `orders-page`); ESLint dirigido a Orders/rutas/inicio, Prettier y `git diff --check` terminaron correctamente. La compilación reporta avisos previos de Browserslist y presupuestos SCSS, incluido aviso del SCSS de comandas dentro del límite de error. La migración `20261222` no está confirmada en Supabase; no se ejecutó SQL, RLS ni flujo real.
- Último avance: pago dividido con migración `20261224`, asignación por método y ajuste de anulación mixta; búsqueda/filtro local de comandas. ESLint dirigido a Ventas, `git diff --check` y `npm run build` terminaron correctamente. El build conserva avisos de Browserslist y presupuestos SCSS de 2 KB; no se dispone de verificación SQL/Supabase.
- Continuación: pago dividido integrado también al cobro de comandas mediante `complete_order_sale_v2`. Prettier, ESLint dirigido a Orders y `npm run build` terminaron correctamente; `git diff --check` debe correrse al cierre. La RPC no se ha ejecutado en Supabase.
- Traspasos de inventario entre sucursales: build, ESLint dirigido a Inventario, Prettier y `git diff --check` terminaron correctamente. `inventory.page.scss` quedó en 3.54 KB (< 4 KB de error). Git emitió advertencias habituales de conversión LF/CRLF; no hubo error de whitespace. La migración `20261225` y el SQL de costo promedio siguen sin ejecución/validación remota.
- Continuación de recepción: se añadió conteo por artículo y motivo obligatorio de faltante/daño, más el valor de pérdida estimado con el costo snapshot. Prettier, ESLint dirigido, `git diff --check` y `npm run build` terminaron correctamente; SCSS de Inventario permanece en 3.54 KB (< 4 KB). La migración `20261225` requiere revisión SQL y validación remota; la recepción se confirma en una operación final, sin múltiples entregas parciales posteriores.
- Búsqueda/paginación de comandas: `npm run build` terminó correctamente. El primer build excedió por 73 bytes el límite SCSS de Orders; se retiró el estilo local de paginación y se reutilizó la rejilla existente. En el build final Orders quedó en 3.92 KB (< 4 KB); permanecen advertencias de Browserslist y presupuesto de estilo de otros componentes. No se ejecutó SQL contra Supabase ni pruebas automatizadas.
- Ventas en espera en los tres adaptadores locales: `npm run build` terminó correctamente, `node --check` pasó para `electron/main.js`, `preload.js` y `localdb.js`, Prettier y `git diff --check` terminaron correctamente (Git mostró solo avisos de conversión LF/CRLF en archivos ya modificados). No se probó restauración con reinicio real de Electron/Android/Web ni cobro después de cambios de precio.
- Teclado/escáner: el build Angular terminó correctamente tras añadir búsqueda F2 y alta por Enter; Prettier pasó. No se probó en un lector de códigos físico ni con la configuración de una tablet.

- `npm run build`: terminó correctamente después de añadir las rutas de sucursales, equipo, bitácora y catálogo.
- `npm run build`: volvió a terminar correctamente después de conectar el catálogo a SQLite por IPC.
- `npm run build`: terminó correctamente tras añadir la administración de impuestos al catálogo.
- `npm run build`: terminó correctamente tras añadir la primera pantalla de ventas y cobro.
- `npm run build`: terminó correctamente tras agregar outbox local de ventas y reintento por conexión.
- `npm run build`: terminó correctamente tras agregar la pantalla de inventario y el ledger por sucursal.
- `npm run build`: terminó correctamente tras integrar turnos de caja, movimientos, arqueo y asociación de ventas; se reportaron avisos de Browserslist y presupuestos SCSS existentes.
- `npm run build`: terminó correctamente con el módulo de reportes; ESLint dirigido y `git diff --check` también terminaron correctamente.
- `npm run build`: terminó correctamente tras integrar recepción de compras; ESLint dirigido, `node --check electron/localdb.js` y `git diff --check` terminaron correctamente.
- Verificación final de este avance: `npm run build` (código 0), ESLint dirigido a caja/reportes/compras/ventas/rutas/inicio (código 0), `node --check electron/localdb.js` y `git diff --check` (código 0).
- Verificación posterior: build Angular (código 0), ESLint dirigido a autenticación, PIN, historial, compras, reportes, caja, ventas, inicio y rutas (código 0), `git diff --check` (código 0).
- El build conserva avisos de navegadores antiguos en Browserslist y presupuestos SCSS de varias páginas. No se ejecutaron pruebas automatizadas ni pruebas contra Supabase real.
- ESLint dirigido a la pantalla/servicio de ventas, rutas e inicio; Prettier y `git diff --check`: terminaron correctamente.
- ESLint dirigido a inventario, ventas, rutas e inicio; `node --check` de Electron y Prettier terminaron correctamente en la última iteración.
- ESLint dirigido a ventas y al puente Electron; `node --check` en los tres archivos Electron: correcto tras persistencia de ventas.
- `node --check electron/localdb.js electron/main.js electron/preload.js` (ejecutado como tres comprobaciones individuales): terminó correctamente.
- ESLint dirigido a `catalog.local-store.ts` y `pos-bridge.d.ts`, Prettier y `git diff --check`: terminaron correctamente en esta iteración.
- ESLint dirigido a `catalog.service.ts` y `catalog.page.ts`, Prettier y `git diff --check`: terminaron correctamente tras añadir impuestos.
- ESLint dirigido a los archivos TypeScript modificados: terminó correctamente.
- Prettier y `git diff --check`: terminaron correctamente en los archivos revisados.
- El build advierte targets de Browserslist antiguos y estilos de componentes por encima del aviso de 2 KB. No impide compilar; el CSS de catálogo quedó debajo del error de 4 KB.
- No se ejecutaron pruebas unitarias, E2E, pgTAP ni pruebas contra una base Supabase real.

## Estado de Git y base de datos

- Los cambios descritos siguen sin commit; aparecen como modificados/nuevos en `git status`.
- El usuario confirmó el 6 de diciembre de 2026 que aplicó en Supabase las migraciones `20261206` a `20261214`. No se inspeccionó el historial remoto desde este entorno.
- La migración SQL de venta fue aplicada según confirmación del usuario; aún falta verificar `complete_sale` y los permisos/RLS, y correr el flujo contra la base real.
- La migración SQLite local de catálogo se crea en el código, pero no se probó abriendo una instancia de Electron ni realizando una operación de punta a punta.
- Consulta [Pendiente](pendiente.md) para el orden de activación y el siguiente trabajo.

## Configuración modular por sucursal · 6 de diciembre de 2026

- Se creó `supabase/migrations/20261230000000_branch_module_configuration.sql` con defaults por giro, migración de módulos base existentes, RPC `save_branch_configuration`, clonación de sucursal y registro de auditoría.
- `/branches` ahora permite seleccionar módulos para cada ubicación y adaptar la propuesta del giro. Se conserva la selección existente al editar; cambiar el giro inicia la configuración con sus módulos recomendados.
- Inicio muestra accesos directos reales por módulo habilitado y permiso del usuario. Se añadieron guardas de rutas; permisos de servidor siguen en Supabase/RLS. Las sucursales antiguas se mantienen operables mientras no tienen módulos configurables.
- La acción Clonar crea otra sucursal con giro, módulos, configuración de recibo, horario, precios y costos por producto. No copia movimientos ni saldos de inventario; el catálogo de productos es compartido por negocio. Registra `branch.cloned` con conteo de precios copiados.
- Verificación local: `npm run build` finalizó con código 0. Persisten advertencias Browserslist y SCSS de componentes. Prettier pasó en los archivos Angular tocados. La migración no se ejecutó ni validó con PostgreSQL/Supabase.

## Mejora visual global e importación de catálogo · 6 de diciembre de 2026

- Se unificaron tokens Ionic para color, superficies, botones, tarjetas, campos, etiquetas, foco visible y tipografía; se dejó una apariencia clara y consistente que no cambia automáticamente al modo oscuro del sistema. Se añadieron ajustes globales para pantallas pequeñas, objetivos táctiles y movimiento reducido.
- `src/index.html` declara idioma `es-MX`, un título propio y permite el zoom accesible del navegador en móvil.
- La importación CSV reconoce encabezados en español/inglés, separadores coma/punto y coma/tabulación, montos locales, alias de unidades y precisión/costo opcionales. Hace validación antes de guardar por filas, detecta SKU/código de barras duplicados, limita el archivo a 10 MB y la importación a 25,000 filas, y muestra el detalle de errores; los cambios siguen entrando al outbox local.
- `npm run build` finalizó con código 0 después de los cambios. Prettier pasó en los archivos formateados. Siguen los avisos de Browserslist y SCSS por encima del warning de 2 KB; todos quedan por debajo del error de 4 KB. La interfaz requiere QA visual manual en desktop, móvil y dispositivos reales.

## Diseño visual de todas las vistas · 6 de diciembre de 2026

- Se rehízo el inicio de sesión como una vista de bienvenida profesional: identidad de marca, explicación breve del producto, formulario con jerarquía clara, mensajes accesibles, estados de carga y adaptación móvil.
- Se completó el sistema visual global con tratamientos por módulo: inicio y métricas, catálogo y productos, venta/cobro, inventario/traspasos, comandas/cocina, compras/proveedores, historial/recibos, reportes, caja, sucursales/equipo y auditoría.
- Se ajustaron jerarquía tipográfica, superficies y bordes, espaciado, estados de operación, contraste, agrupación de tarjetas y reglas responsivas para tablet y teléfono. Los estilos se apoyan en las clases reales de cada página y en los tokens globales de Ionic.
- Archivos principales de este bloque: `src/app/features/auth/login.page.ts` y `src/global.scss`. La importación CSV y módulos funcionales de iteraciones anteriores siguen descritos en sus secciones previas.
- Verificación: `npx prettier --write src/app/features/auth/login.page.ts src/global.scss`; `git diff --check`; `npm run build` completó con código 0. Quedan las advertencias de Browserslist antiguo y presupuestos de estilos por componente (incluido el login); no impiden compilar.
- Límite de verificación: no se hizo recorrido visual manual de todas las rutas con datos reales ni se compararon capturas en escritorio/tablet/teléfono. Consultar [pendiente](pendiente.md).

## Rediseño visual para todas las pantallas y plataformas · 6 de diciembre de 2026

- Se amplió el tema global con paleta más viva (índigo/azul, turquesa, violeta, coral, ámbar y verde), fondos ambientales, tarjetas con jerarquía y estados interactivos animados.
- Cada módulo tiene ahora un color acento propio: inicio, catálogo, sucursales, equipo, bitácora, inventario, ventas, comandas, compras, reportes, caja, historial y PIN. Se agregaron clases explícitas de módulo para catálogo, sucursales, equipo y auditoría.
- Se añadieron transiciones al entrar a cada vista, aparición escalonada de tarjetas, elevación suave al pasar el cursor y respuesta táctil al pulsar. El sistema respeta la preferencia de movimiento reducido ya definida.
- Se revisaron puntos de quiebre para teléfono (incluidos 320–380 px), tablet, escritorio y monitores amplios: formularios apilables, tarjetas de dos columnas, tabs desplazables, botones táctiles y límites de ancho cómodos. Se conservan áreas seguras inferiores en móviles.
- Las reglas globales usan selectores de mayor especificidad para atravesar el encapsulado CSS de Angular en los componentes Ionic.
- Archivos: `src/global.scss`, `src/theme/variables.scss`; se añadieron las clases de raíz `catalog-page`, `branches-page`, `staff-page` y `audit-page` en sus respectivos HTML.
- Verificación: Prettier en los archivos modificados, `npm run build` terminó con código 0 y `git diff --check` sin errores. Persisten advertencias de Browserslist y presupuestos SCSS; no bloquean el build.
- Falta inspección visual interactiva en resoluciones y dispositivos reales y validar los recorridos de impresión/táctiles; el build no confirma esas condiciones. La capa de animación es decorativa y no cambia las operaciones del POS.

## Vistas pendientes completadas en rediseño · 6 de diciembre de 2026

Se reforzaron específicamente las pantallas indicadas por el usuario: login/auth, inventario, órdenes/cocina, compras, reportes, ventas, historial de ventas, PIN/seguridad, inicio y shell `app.component`. El login ahora usa un panel índigo/teal, tarjeta de acceso elevada, foco visual en campos y animación de entrada. Inventario prioriza existencias/movimientos; comandas destacan compositor, cola y estados; compras usan jerarquía cálida; reportes elevan KPIs; ventas separa catálogo y cobro; historial diferencia recibos/devoluciones; PIN tiene una superficie enfocada. El inicio conserva contexto de negocio/sucursal con hero y módulos; `app.component` define fondo, ancho mínimo móvil, overflow horizontal y shell Ionic.

Se verificó la cascada del login con Angular encapsulado y se ajustó con selectores globales más específicos. Los estilos respetan `prefers-reduced-motion` y consideran área segura móvil. Archivos: `src/global.scss`, `src/app/app.component.html`, `src/app/app.component.scss`, `src/app/app.component.ts`. `npm run build` finalizó con código 0 y `git diff --check` pasó; permanecen avisos de Browserslist y budgets de SCSS. El build no sustituye la revisión visual en hardware real.

## Vistas restantes del POS · 6 de diciembre de 2026

Se completó la segunda pasada visual para catálogo, sucursales, caja, equipo y bitácora, que el usuario señaló como aún faltantes. Catálogo ahora organiza productos/categorías en cuadrículas fluidas y destaca la búsqueda/sincronización/importación. Sucursales y equipo usan tarjetas con acciones y metadatos legibles. Caja separa apertura, entradas/retiros, arqueo y movimientos. Bitácora organiza filtros y eventos en una secuencia escaneable. Los estilos están en `src/global.scss` y reutilizan sus clases de página existentes.

Verificación: Prettier y `git diff --check` pasaron; `npm run build` finalizó con código 0. Se mantienen advertencias conocidas de Browserslist y presupuestos SCSS. Sigue pendiente inspección manual a varios anchos/dispositivos y de estados con datos reales; véase [pendiente](pendiente.md).

## Estilos locales por módulo · 6 de diciembre de 2026

Se trasladó parte de la identidad visual a los archivos propios de las vistas para que el trabajo se refleje dentro de sus carpetas, además del tema común:

- `features/auth/login.page.ts`: colores de marca índigo/teal en el panel de acceso, campos y botón.
- `features/audit/audit.page.scss`: acentos azul gris y tono de bitácora.
- `features/branches/branches.page.scss`: acentos azules para configuración multi-sucursal.
- `features/cash/cash.page.scss`: superficie y estados de caja en verde financiero.
- `features/catalog/catalog.page.scss`: acentos violeta para organización del catálogo.
- `features/inventory/inventory.page.scss`: paleta teal para existencias.
- `features/orders/orders.page.scss`: paleta cálida para comandas.
- `features/purchases/purchases.page.scss`: acento ámbar para compras.
- `features/reports/reports.page.scss`: acento azul para indicadores.
- `features/sales/sales.page.scss`: acento teal para cobro.
- `features/sales-history/sales-history.page.scss`: acento violeta para recibos/devoluciones.
- `features/security/pin.page.scss`: acento azul para el PIN.
- `features/staff/staff.page.scss`: acento rosa para equipo/roles.
- `home/home.page.scss`, `app.component.scss/html/ts` y `shared/pos-design-tokens.scss` completan panel, shell y tokens comunes; `global.scss` carga el token compartido y mantiene animaciones/responsive entre módulos.

Verificación: `npx prettier` en hojas/componente; `git diff --check`; `npm run build` terminó con código 0. Continúan advertencias Browserslist y presupuestos SCSS; login queda a 3.95 kB, bajo el error de 4 kB. No se ejecutaron pruebas automatizadas ni recorrido visual en dispositivos. La carpeta `core` contiene servicios/guards y no vistas, por eso no se añadieron estilos allí.

## Composición visual basada en referencias · 6 de diciembre de 2026

Se combinó el panel administrativo oscuro, el dashboard azul con tarjetas KPI de varios acentos y el punto de venta verde/táctil en un sistema único:

- Se añadió navegación lateral persistente en escritorio/tablet ancha desde `src/app/app.component.html` y `app.component.ts`. Agrupa operación y administración, identifica negocio/sucursal y muestra accesos según permisos y módulos activos de la sucursal; incluye sesión y cierre.
- El lateral se oculta por debajo de 900 px para dejar el área de trabajo completa en teléfono/tablet compacta. En esas pantallas se mantiene el regreso al inicio de los encabezados existentes y los accesos del dashboard. La impresión oculta navegación.
- Tokens compartidos en `src/app/shared/pos-design-tokens.scss`: navy, azul, verde de acción, superficies y acentos de indicadores.
- El dashboard distingue los módulos con tarjetas en azul, verde, ámbar y violeta. Reportes marcan KPIs con los mismos acentos. En ventas, el catálogo usa tarjetas verdes/táctiles y el botón de cobro queda verde, grande y destacado.
- Las vistas administrativas y operativas conservan superficies claras con bordes/acento de módulo, dentro del marco lateral navy. No se añadieron métricas ficticias: inicio mantiene accesos funcionales y los KPIs que usan reportes provienen de datos existentes.
- Archivos: `src/app/app.component.html`, `src/app/app.component.ts`, `src/app/app.component.scss`, `src/app/shared/pos-design-tokens.scss`, `src/global.scss` y estilos locales previamente documentados.
- Verificación: Prettier, `git diff --check` y `npm run build` pasaron. Siguen advertencias de Browserslist y presupuestos SCSS (ninguno supera el error de 4 kB). Falta una revisión visual con sesión activa y tamaños físicos para verificar layout, navegación y contraste.

## README de raíz · 6 de diciembre de 2026

Se creó `README.md` en la raíz con descripción, instalación, comandos existentes, configuración del cliente Supabase sin copiar claves privadas, cautelas para aplicar migraciones, plataformas web/Android/Electron, estado iOS, módulos y enlaces al estado detallado. Se documenta que el registro actual confirma remoto solo hasta `20261214`; las posteriores necesitan verificación. Es un cambio documental, sin cambios de lógica ni nueva compilación.

## Ampliación del README general · 6 de diciembre de 2026

Se desarrollaron las secciones de arquitectura/capas, rutas y permisos, flujos de venta/traspaso/compra/devolución, persistencia offline por plataforma, impresión, familias de migraciones, estructura por feature, limitaciones y checklist previo a release. También se corrigió la instrucción de Electron: en modo local el build web solo se sirve cuando `POS_DIST=1`; en desarrollo usa el servidor `localhost:8100`. No se cambió lógica de la aplicación.
