# Pendientes y siguiente trabajo

Última actualización: 6 de diciembre de 2026.

## Devoluciones parciales · validar migración `20261229`

- Aplicar migraciones posteriores a `20261214` en orden, incluida `20261229000000_partial_sale_returns.sql`; verificar las columnas/funciones resultantes y los triggers de actualización de comanda.
- Probar devolución parcial por producto y cantidad, dos devoluciones sucesivas, retry del mismo ID, venta de tasa incluida/excluida, partidas fraccionarias, mezcla de métodos de pago, egreso de caja e inventario reintegrado una sola vez.
- La terminal/transferencia aún se reembolsa fuera del POS: después de efectuarlo, registrar referencia y confirmar. No hay integración automática con adquirente ni notas de crédito fiscales.
- Validar reportes netos de devolución y permisos/RLS con varias sucursales y roles; no se ejecutó SQL contra Supabase real.

## Recepciones parciales de traspasos · validar migración nueva

- Aplicar `20261228000000_partial_inventory_transfer_receipts.sql` después de las migraciones `20261225`–`20261227` y confirmar que Supabase reconoce el RPC de cinco argumentos; la UI bloquea la RPC anterior de recepción.
- Probar dos entregas parciales, retry con el mismo ID, cerrar una línea con faltante documentado, cancelar el saldo restante y confirmar que ledger/stock/costo no se dupliquen.
- Ejecutar pruebas de autorización cruzada de sucursales, RLS de recibos, llamadas simultáneas y recepción tras cancelar. El build local no verifica funciones SQL.

## Órdenes de compra añadidas · validación pendiente

- Aplicar/verificar `20261227000000_purchase_orders.sql` después de que `20261215`–`20261226` estén confirmadas. Esta migración depende de proveedores, recepción de compras, ledger y tabla de auditoría existentes.
- Revisar la migración con el esquema real de Supabase y verificar RLS, permisos `purchases.manage`, recepción parcial/replay, costos, cancelación parcial y transacciones bajo concurrencia.
- La interfaz permite editar borradores y conserva el ID al reintentar el guardado. Aún no incluye impresión/exportación de la orden. El precio del pedido queda como snapshot al guardarlo.
- El flujo necesita una prueba manual en Supabase: crear orden, enviar, recibir parcialmente en dos entregas, comprobar existencias/costo/auditoría, repetir una solicitud y cancelar el saldo restante.

## Configuración de módulos por sucursal · validar migración `20261230`

- Aplicar `20261230000000_branch_module_configuration.sql` después de las migraciones previas, y verificar `save_branch_configuration` con owner/admin, branch settings, módulos y evento de auditoría.
- Confirmar que `branches.modules` y `business_types.default_modules` tienen las propuestas esperadas; probar editar sin cambios, cambiar giro, marcar/desmarcar cada módulo y guardar dos sucursales del mismo negocio con configuraciones distintas.
- Validar en runtime que dashboard y rutas coinciden con sucursal/permisos. El guard mejora navegación del cliente; funciones RPC y RLS siguen siendo la autorización de servidor.
- La UI convierte `PGRST202`/`42883` en una instrucción para aplicar `20261230`; antes de migrarla se conserva compatibilidad de lectura/navegación con los valores de módulos heredados.
- La clonación copia configuración de sucursal y precios/costos, no saldos ni historial de movimientos. Probar con catálogos grandes, productos archivados, cambios concurrentes de precio y permisos/RLS; decidir si el negocio necesita una opción separada para copiar mínimos de inventario.

## Verificación posterior de migraciones Supabase

El usuario confirmó el 6 de diciembre de 2026 que aplicó las migraciones nuevas hasta `20261214`, incluidas caja y recepción de compras. No volver a aplicarlas sin revisar antes el historial remoto. Desde este entorno no se inspeccionó directamente Supabase.

- Confirmar que están disponibles `save_branch`, `deactivate_branch`, `organization_staff`, `save_org_membership`, `remove_org_membership`, `organization_audit_log`, las funciones de categorías/productos y `complete_sale`.
- Verificar privilegios `authenticated`, RLS y aislamiento entre dos negocios con usuarios owner, admin, manager y cashier.
- Completar una venta controlada y comprobar cabecera, partidas, pago, cambio y evento de auditoría en la misma transacción.
- Confirmar la migración `20261210000000_sales_checkout.sql` en el historial antes de probar `/sales`.
- Verificar en el historial remoto que `20261211` a `20261214` figuren aplicadas; la confirmación proviene del usuario, no de una consulta directa a Supabase.
- Validar con base real el flujo de precio versionado, descuento de existencias, asignación de ventas a sesión, recepción de compra y entradas al ledger; comprobar replay/idempotencia, RLS y arqueo.

## Validación funcional y de seguridad pendiente

- Ejecutar pruebas de RLS y pgTAP para aislamiento entre tenants, permisos por rol/sucursal, último owner, auto-remoción, PIN huérfano y errores transaccionales.
- Verificar contra Supabase que la paginación de auditoría no repite eventos y que las fechas usan la zona horaria correcta.
- Probar alta/edición/desactivación de sucursales con Internet interrumpido y reconectado; el CRUD actual es remoto y no implementa cola offline.
- Validar que el correo de una cuenta registrada se normaliza correctamente y que miembros duplicados por el mismo alcance actualizan el rol esperado.
- Añadir pruebas E2E para crear sucursales, asignar roles, aislar al cajero y consultar la bitácora.
- Revisar que los permisos de ejecución de las nuevas funciones quedaron limitados a `authenticated` en el entorno aplicado.
- Validar las migraciones `20261211`–`20261214` ya confirmadas por el usuario; el código cliente espera `complete_sale_v4` y `receive_purchase`.

## Sprint 1 y Sprint 2 que siguen incompletos

- Cache local offline de perfil, membresías y permisos; hoy `AuthService` los vuelve a cargar desde Supabase.
- La configuración personal de PIN ya deriva y guarda hash PBKDF2. Falta autenticación/switch de cajero por PIN, enrolar PIN a otros miembros con autorización adecuada, recuperación y límites de intentos.
- Invitación/alta de cuentas del equipo. La pantalla solo asigna un correo que ya corresponde a un usuario existente.
- Permisos ajustables por negocio; la tabla `permissions` sigue siendo global por rol.
- Actualización en tiempo real de la auditoría; filtros y exportación CSV ya tienen código, pero dependen de `20261216` y necesitan validación remota.
- Completar datos de sucursal: carga de logo y configuración estructurada de horario semanal; el horario actual es texto libre y moneda se fija en MXN.
- Flujo para clonar sucursal y su catálogo.
- Panel del operador de plataforma desde la UI para listar/suspender negocios; las funciones/migraciones base existen, no se encontró pantalla en `src/app`.
- Revisión del checklist restante de Sprint 0. `docs/hardware.md` existe, pero sus modelos y pruebas de impresora, lector, báscula y tablet aún tienen campos de ejemplo o vacíos.

## Sprint 3: catálogo aún incompleto

- Completar la estrategia local web: catálogo/ventas usan IndexedDB en web. El plan pide SQLite WASM sobre OPFS; aún no está implementado.
- Ejecutar y verificar el catálogo dentro de Electron: confirmar inicialización de la migración SQLite v1, lectura, escrituras, desactivación y persistencia tras reiniciar. No se inició Electron ni se probó la base local en esta iteración.
- Verificar ventas en espera en IndexedDB, SQLite móvil y la migración local SQLite v5 de Electron: guardar varias por sucursal, reiniciar/cerrar y abrir, recuperar una cambiando cantidades, alternar de sucursal, cobrar offline y limpiar el borrador solo después de guardar el cobro. El build y la revisión sintáctica JS no reemplazan esa prueba de persistencia real.
- Verificar persistencia IndexedDB en Electron con `file://`, en WebView de Android/iOS y en navegadores objetivo; probar cerrar/reabrir, falta de espacio y corrupción de almacenamiento.
- El perfil, membresías, sucursales y permisos tienen copia temporal de 24 horas en `localStorage`; falta cifrado en reposo, pruebas de expiración/revocación y políticas para deshabilitar acciones administrativas con permisos cacheados.
- Validar la cola outbox y la política de conflicto server-wins con dos dispositivos y relojes desfasados. No se ejecutaron estas pruebas.
- Añadir pruebas E2E del CSV con comillas, SKU/código duplicados, importación grande, producto pesado y actualización de precio por sucursal.
- La relación tasa-producto y el cálculo fiscal se implementaron en `20261215`; faltan aplicar esa migración y probar tasa incluida/excluida, redondeos y sincronización offline en Supabase real. La configuración de tasas continúa siendo online.
- Variantes, grupos/modificadores y precios/listas avanzadas aún no están en el esquema/pantalla de esta primera entrega.
- La prevalidación CSV omite filas inválidas antes de guardarlas; si falla una sincronización posterior por unicidad o conflicto de versión, la entrada puede quedar en el outbox. Hace falta un panel para resolver/reintentar conflictos pendientes.
- Definir retención/cifrado del catálogo local y respuesta ante sesión revocada mientras el dispositivo está desconectado.
- Validar la nueva importación CSV con archivos Excel UTF-8 y BOM, coma/punto y coma/tabulación, comillas multilínea, montos `1.250,50`/`1,250.50`, SKU repetido, categoría nueva, valores fuera de precisión y errores reales del servidor. El reporte muestra las primeras 20 filas inválidas; no se hizo prueba automatizada ni con CSV de gran tamaño.
- Implementar una cola/panel de conflictos del outbox de catálogo: actualmente se informa el error por fila al importar y el mensaje de sincronización, pero no hay editor para resolver conflictos después de que el cambio ya quedó pendiente.

## Siguiente fase funcional

Después de validar la aplicación remota que el usuario confirmó, seguir con Sprint 3:

1. Verificar en Supabase las migraciones `20261206` a `20261214` que el usuario confirmó como aplicadas y validar sus funciones/RLS.
2. Validar operaciones offline y reinicio en Electron y Android; el plugin nativo ya compila. Completar SQLite WASM/OPFS para web y probar conflictos/sincronización.
3. Aplicar `20261215`–`20261230` en orden en Supabase; verificar filtros, fiscalidad, cancelación, mínimos, proveedores, costos, comandas, cobro enlazado, pago dividido, traspasos/recepciones parciales, devoluciones, módulos por sucursal, clonación, permisos y RLS. La confirmación existente cubre solamente hasta `20261214`.
4. Terminar Sprint 3 con RLS, carga inicial/incremental y catálogo probado sin Internet.
5. Completar Sprint 3 y continuar el flujo de venta/caja descrito abajo.
6. Aplicar y validar `20261230` antes de guardar configuraciones personalizadas de módulos en sucursales.

## Ventas y caja: primer corte y pendientes

- Ya existe persistencia/outbox offline de ventas y reintento por conexión; faltan probar el ciclo sin red y validar conflictos/precios en Supabase/Electron/WebView.
- El pago dividido ya tiene código en `20261224`, pero esa migración no está aplicada ni validada. Cobro dividido es solo online, las partes deben ser importes exactos y no se admite cambio en componente de efectivo; habilitar persistencia offline y reintento entre dispositivos.
- Añadir propinas y descuentos autorizados. Impuestos por artículo y cálculo fiscal tienen código en `20261215`, pendiente de migrar y validar.
- Validar F2 y lectura de códigos con los lectores físicos y tablet objetivo; la búsqueda Enter solo agrega coincidencias exactas únicas de SKU/código o un único resultado de texto.
- Robustecer cierre de caja con control de ventas offline pendientes entre varios dispositivos (la pantalla bloquea pendientes locales de su propio dispositivo), probar sesión cerrada con reintentos y definir transferencia de turno.
- El historial incluye recibo, cancelación total y captura de devoluciones parciales con motivo, reverso proporcional de stock, cálculo de impuestos y ajustes de caja/pago. Falta aplicar/validar `20261217` y `20261229`, probar búsqueda por folio y desarrollar integración de reembolsos con proveedor de pagos/notas de crédito.
- El primer descuento ledger, mínimos/alertas, catálogo de proveedores, recepción básica y traspasos entre sucursales tienen código; faltan validar transacciones y política de stock negativo, además de órdenes de compra, pagos y cantidades pesadas en escenarios reales.
- Probar idempotencia bajo reintentos concurrentes, RLS, límites monetarios y precios cambiados desde otro dispositivo.

Inventario, turnos de caja, reportes, historial/recibos, PIN personal, recepción inicial de compras y captura/cola/cobro de comandas tienen implementaciones en `src/app/features`; falta probarlas en Supabase y completar el ciclo de compras/proveedores.

## Comandas y cocina

- El 6 de diciembre se simplificó el `UPDATE` de `edit_order` en `20261222` para separar el armado del JSON y el guardado. Aplicar en orden `20261222` → `20261223` → `20261224` → `20261225`; los errores `42P01` de `20261223`/`20261224` dependían de `orders` ausente por el primer fallo. Si Supabase indica que una tabla o función ya existe al repetir una migración, detenerse y consultar el estado de esa migración antes de seguir para evitar aplicar solo una parte. Aún falta confirmar la ejecución exitosa.
- El error adicional `42883` menciona `receive_inventory_transfer(uuid,uuid)`, firma que no crea el código actual: `20261225` define una función de tres parámetros y `20261228` la reemplaza por una de cinco; el cliente ya envía cinco. El SQLSTATE reportado junto a la línea `) where id=v_order.id;` no basta para atribuir ese error a la migración 25. Aplicar `20261228` después de `20261225`; si persiste el error, guardar el nombre del archivo ejecutado y el bloque completo del error de Supabase (incluido `CONTEXT` y `LINE`) para ubicar la llamada que está intentando los dos argumentos.
- La UI ahora requiere `search_branch_orders` de `20261226000000_branch_order_search.sql`, que debe aplicarse después de `20261225`. Revisar el RPC/índice en Supabase, probar búsqueda literal con `%`, `_` y `\`, permisos por rol, conteo vacío y paginación mientras llegan comandas nuevas. Usa desplazamiento y la posición puede cambiar si se insertan pedidos entre páginas; valorar cursor por fecha/ID para historiales de gran volumen.
- Aplicar y validar en orden `20261215`–`20261225`; probar aislamiento entre negocios/sucursales y permisos de mesero, caja, cocina y gerencia en Supabase real.
- Aplicar y validar `20261225000000_branch_inventory_transfers.sql` tras `20261224`; probar reservas concurrentes de stock, idempotencia, permisos independientes en origen/destino, recepción exacta/con diferencias, cancelación, costo promedio y RLS. La nueva recepción parcial está implementada localmente, pero falta validarla según el bloque anterior.
- El cobro dividido ya está conectado en el código para ventas y comandas con `20261224`, pero la migración no está aplicada ni validada. Verificar reintentos concurrentes, impuestos, arqueo, anulación/reembolso mixto y reverso desde historial; probar operación offline para pagos divididos.
- La edición simple versionada de partidas ya guarda autor, motivo y snapshot antes/después mientras la comanda sigue nueva. Faltan modificadores (tamaños, extras, ingredientes, combos), receta y reglas de cambios después de iniciar preparación; validar la nueva RPC y bitácora en Supabase.
- La vista de historial por comanda muestra hasta 100 eventos, autor, motivo y snapshot antes/después. Falta añadir paginación/búsqueda por fecha, estado, mesa, cliente y folio; la lista de comandas carga hasta 100 recientes por sucursal.
- La cola ya permite filtrar en cliente por texto (folio, mesa, cliente o nota) y estado, pero solo dentro de los 100 pedidos ya cargados. Implementar paginación y búsqueda por servidor antes de usarla como historial operativo de alto volumen.
- La cocina consulta por polling cada 15 segundos; considerar Realtime/cola persistente, reintentos y modo offline al probar varios dispositivos.
- Añadir impresión de comanda por impresora de cocina (sin precios cuando corresponda), además de Bluetooth móvil y pruebas físicas.

## Reportes: primer corte y límites

- Existe `/reports` con rango de fechas, ventas completadas, ticket promedio, ventas por método, productos vendidos y exportación CSV.
- Alinear límites de fecha con la zona horaria de cada sucursal y validar resultados contra cierres reales.
- Añadir notas de crédito fiscales, desgloses por horario/cajero, exportación Excel/PDF y alertas configurables. Las devoluciones parciales ya tienen código local, pero faltan migrar y validar; el consolidado/comparativo por sucursal, utilidad por costo congelado y valor actual de inventario ya tienen código; migraciones 20–21 y ciclo de costo promedio siguen sin validar en Supabase.

## Trabajo de ingeniería antes de release

- Validar impresión ESC/POS con impresoras físicas; Electron ya soporta TCP y compartida de Windows, pero no se ha probado hardware real. Completar impresión Bluetooth móvil y comprobar apertura de cajón.

- Aplicar y comprobar en orden las migraciones posteriores al último corte confirmado por el usuario: `20261215` impuestos, `20261216` filtros, `20261217` cancelación, `20261218` mínimos, `20261219` proveedores, `20261220` snapshots de costo, `20261221` promedio ponderado, `20261222` comandas/cocina, `20261223` cobro de comandas y `20261224` pago dividido/anulación mixta. La confirmación del usuario solo cubre hasta `20261214`.
- Cancelaciones/devoluciones con tarjeta o transferencia registran su importe y dejan un pendiente externo; el operador confirma el reembolso con referencia. Falta automatizarlo con la terminal/proveedor y generar notas de crédito.
- No se ha validado el cierre de caja ante reembolsos, transferencias de turno y operaciones de efectivo en caja abierta en el servidor real.

- Sustituir placeholders de `src/environments/environment.prod.ts` por configuración del proyecto Supabase de producción; nunca usar `service_role` en el cliente.
- Resolver las advertencias de Browserslist y ajustar o reducir presupuestos de estilos por componente.
- Ejecutar suite unitaria, E2E, pruebas de RLS y compilaciones de escritorio/móvil en el entorno correspondiente.
- Confirmar CI, ramas/PR, registro de hardware real, respaldos y estrategia de release.
- Realizar revisión visual manual de login, inicio, catálogo, venta, inventario, caja, comandas, compras, historial, reportes, administración y bitácora en escritorio, tablet y teléfono. El tema global quedó armonizado, pero no se han capturado ni aprobado vistas reales de todos los flujos.
- El checkout continúa en una ruta dentro de OneDrive; moverlo fuera de OneDrive quedó listado como tarea en el resumen del proyecto, no se hizo aquí.

## Diseño y revisión visual · 6 de diciembre de 2026

- Se mejoraron globalmente las vistas y se creó un inicio de sesión nuevo, pero aún falta revisión humana/visual de cada ruta a distintos anchos: inicio, catálogo, venta, inventario, caja, comandas, compras, historial, reportes, sucursales, equipo y auditoría.
- Verificar diálogos, tablas largas, mensajes vacíos/error/carga, contraste y navegación táctil con el flujo real conectado. La compilación correcta no verifica la experiencia visual ni los datos de Supabase.
- Resolver la advertencia del presupuesto de estilos Angular del login (3.98 kB frente a 2 kB) y evaluar presupuestos de otras páginas; revisar la lista de navegadores antiguos en Browserslist.

## Revisión visual multidispositivo del nuevo tema · 6 de diciembre de 2026

- Recorrer cada módulo en 320/375 px, teléfono grande, tablet vertical/horizontal, escritorio y ventana Electron redimensionada. Confirmar que encabezados, tabs, filtros, tablas, pagos y diálogos no creen scroll horizontal accidental.
- Revisar contraste del hero índigo del inicio, tarjetas por módulo, estados de éxito/error/pendiente y los acentos de catálogo, sucursales, equipo, auditoría, inventario, venta, comandas, compras, reportes, caja, historial y PIN.
- Confirmar funcionamiento sin hover en pantallas táctiles y con `prefers-reduced-motion`; probar las animaciones con listas grandes para que no distraigan durante cobro/cocina.
- Verificar `color-mix()` y `backdrop-filter` en las versiones mínimas de Safari/WebView definidas por el producto; en motores antiguos se espera que se omitan esos realces decorativos.
- Resolver advertencias de presupuestos Angular de estilos (incluido el login) y actualizar Browserslist según la matriz de dispositivos objetivo.

## Vistas operativas de segunda pasada

Pendiente inspeccionar con usuario/sucursal de prueba el login, PIN, inventario, órdenes/cocina, compras, reportes, ventas e historial a 320/375 px, tablet, web y ventana Electron. En especial revisar estados sin datos/error/guardado, contenido largo y scroll de checkout/historial. Las animaciones no se han evaluado con impresoras/dispositivos táctiles reales.

## Verificación de las vistas restantes

Revisar catálogo, sucursales, caja, equipo y bitácora con datos reales en escritorio, tablet y móvil. Confirmar que formularios extensos, permisos, botones de acción, etiquetas, filtros y listas largas no generen desbordamiento; probar caja táctil sin hover y bitácora con texto largo.

## Seguimiento por carpetas

El rediseño ahora tiene cambios locales en todas las carpetas de páginas `features` y `home`, junto con tokens en `shared` y el shell de `app.component`. `core` conserva lógica sin interfaz. Falta capturar/revisar cada ruta en móvil/tablet/escritorio con datos de prueba; confirmar también contraste y tamaños de toque en hardware.

## Navegación lateral y estilos de referencia

Validar con cuentas de permisos distintos que la barra lateral oculte módulos no habilitados y que los enlaces respeten el cambio de sucursal. Revisar viewport 901/900 px, redimensionar Electron, probar login/logout, impresión del ticket y navegación con teclado. Confirmar que en móvil se llega a todos los módulos desde Inicio y que la navegación desktop no cubre contenido.

## Documentación general

El nuevo [README.md](../README.md) describe inicio rápido, configuración, plataformas y estado de migraciones. Mantenerlo sincronizado si cambian scripts, plataformas o la confirmación remota de Supabase; no publicar credenciales privadas.

## Mantenimiento del README

Revisar cada vez que cambien permisos/rutas, contratos RPC, plataforma, alcance offline o scripts. El contenido describe el código y estado del checkout al 6 de diciembre de 2026; no constituye confirmación del estado remoto de Supabase ni certificación de hardware.
