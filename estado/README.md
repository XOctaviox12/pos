# Estado del proyecto POS

Última actualización: 6 de diciembre de 2026.

Esta carpeta conserva el estado de desarrollo para retomar el trabajo en otra sesión sin reconstruirlo desde el historial del chat.

## Documentos

- [Implementado](implementado.md): alcance que ya existe en el repositorio, archivos y verificaciones realizadas.
- [Pendiente](pendiente.md): bloqueos actuales, próximos pasos y trabajo todavía no iniciado.

## Estado resumido

El proyecto tiene un shell autenticado con selector de negocio/sucursal, administración, perfil offline temporal, catálogo, venta/cobro con outbox, ventas en espera locales, búsqueda rápida F2 y alta por Enter de código/SKU, inventario, caja, reportes, recepción de compras, PIN personal e historial/recibos. Se añadieron comandas por sucursal, cola de cocina y cobro transaccional enlazado con venta, inventario y caja; la búsqueda de comandas ya consulta el servidor con páginas de 50 resultados mediante la migración nueva `20261226`. Ventas y comandas incluyen cobro dividido; el historial ahora registra devoluciones parciales con ajustes proporcionales de pagos e inventario, además de cancelación total. Inventario registra traspasos en tránsito, recepciones parciales idempotentes, faltantes/daños con motivo, cancelación del saldo y costo promedio. La nueva migración `20261230` permite configurar módulos por sucursal, clonar sucursales con su configuración/precios y convierte el inicio en accesos directos filtrados por módulo y permisos; el clon comienza con inventario vacío. El usuario confirmó la aplicación en Supabase hasta `20261214`; no se inspeccionó directamente el historial remoto. Hay código para SQLite móvil, impuestos, filtros de auditoría, mínimos, proveedores, órdenes de compra, snapshot de costos, utilidad estimada, valoración de inventario e impresión ESC/POS en escritorio. Las migraciones `20261215`–`20261230` aún no están confirmadas en Supabase; Android compila, pero falta instalación/prueba en dispositivo.

Avance aproximado del alcance funcional del plan completo de 17 sprints: **34%**. El **70%** que se usó antes correspondía a una primera entrega del núcleo, no al roadmap entero. Quedan validar pago dividido y probar su modo offline, modificadores/recetas/combos y gestión de mesas, sincronización multi-dispositivo, web PWA con SQLite WASM, permisos ajustables por negocio, operación por giro, ciclo completo de proveedores/traspasos, reportes completos, pagos/facturación y lanzamiento. El porcentaje no cuenta como terminado un módulo que solo compila: pilotos, hardware, RLS y producción se validan por separado.

Los cambios de código descritos son cambios locales sin commit. El build más reciente pasa con las advertencias conocidas de Browserslist y presupuestos SCSS; Prettier pasa para Inventario. `node --check` de Electron, `npx cap sync android` y `android/gradlew.bat assembleDebug` también finalizaron correctamente en iteraciones previas. No se ejecutaron pruebas automatizadas ni pruebas contra una base Supabase real. El cobro dividido, las órdenes de compra, recepciones parciales de traspasos y búsqueda remota de comandas requieren aplicar en orden las migraciones posteriores a `20261214` y validarse en Supabase.

Se revisaron los errores de ejecución de `20261222`–`20261225`: `edit_order` ahora arma el JSON en una variable antes del `UPDATE`; los `42P01` posteriores dependen de que `20261222` no creó `public.orders`. La firma de recepción cambió de tres argumentos en `20261225` a cinco en `20261228`, y el cliente actual usa cinco; falta identificar el contexto exacto del `42883` reportado con solo dos argumentos. Los archivos están corregidos localmente; reintentar en orden y confirmar las migraciones en Supabase. No se ejecutó ni modificó la base remota.

Se añadió la configuración de módulos y accesos directos por sucursal. Build Angular terminó con código 0; el SQL `20261230` no fue ejecutado contra PostgreSQL ni Supabase. Las sucursales heredadas conservan acceso por permisos hasta aplicar el nuevo catálogo; el permiso backend sigue protegido por RLS.

Se unificó el tema visual global de Ionic, se corrigieron idioma/título y zoom móvil, y se mejoró la validación e informe de importación CSV en español. Build Angular terminó con código 0. Para la evaluación visual completa aún falta probar el flujo en tamaños de pantalla y hardware real; ver [implementado](implementado.md).

El 6 de diciembre se añadió paginación/búsqueda remota para comandas e historial y el build Angular terminó correctamente. Este flujo requiere aplicar `20261226` después de las migraciones previas; no se validó el RPC contra Supabase.

También se añadió la operación local de ventas en espera para web, Android/iOS y Electron. Build, Prettier y `node --check` de Electron finalizaron correctamente; falta verificar persistencia tras reinicio en cada plataforma.

Se añadieron atajo F2 para buscar y alta con Enter por SKU/código de barras. El build y Prettier pasaron; la prueba física con escáner y tablet aún está pendiente.

## Avance de traspasos parciales · 6 de diciembre de 2026

Se añadió una migración nueva y UI para registrar varias entregas de un mismo traspaso, guardar historial/idempotencia por entrega, cerrar faltantes documentados y devolver a origen solo las unidades pendientes si se cancela. Prettier y build Angular pasaron. La migración `20261228000000_partial_inventory_transfer_receipts.sql` no fue ejecutada en Supabase; sigue pendiente todo el ciclo de validación remota indicado en [pendiente](pendiente.md).

La revisión de consistencia también movió la validación de sucursal/permisos antes de bloquear el traspaso y ajustó la detección de esquema opcional para no encubrir errores de autorización. Es revisión de código; sigue faltando SQL real.

## Avance de órdenes de compra · 6 de diciembre de 2026

Se añadió el ciclo inicial de órdenes de compra con borrador, edición, envío, recepción parcial y cancelación; el cliente conserva la recepción directa ya existente. El build Angular pasó. La nueva migración `20261227000000_purchase_orders.sql` no se ha aplicado ni ejecutado contra Supabase. La validación de base real y la impresión/exportación de órdenes siguen pendientes; revisar [implementado](implementado.md) y [pendiente](pendiente.md).

La edición de borradores conserva el ID durante reintentos para evitar duplicados. Prettier y el build Angular pasaron nuevamente; permanecen impresión/exportación y validación de Supabase.

Se añadió tolerancia a que `purchase_orders` todavía no exista: si falta `20261227`, la pantalla oculta las órdenes y sigue permitiendo las recepciones directas. Se verificó con Prettier y build local; la base real aún no se consulta.

## Avance de devoluciones parciales · 6 de diciembre de 2026

Se creó la migración `20261229000000_partial_sale_returns.sql`, el flujo de devoluciones en el historial y el neteo de reportes. Tarjeta/transferencia no se presentan como pagadas automáticamente: quedan pendientes hasta registrar una referencia externa. La migración y RLS no están validadas en Supabase. Revisar casos de prueba y pendientes en [pendiente](pendiente.md).

## Cómo actualizar este estado

Al completar trabajo, actualiza ambos documentos con la fecha, archivos/migraciones modificados, verificaciones ejecutadas y pendientes nuevos. Separa hechos verificados de tareas por confirmar; si el usuario confirma una aplicación remota, regístrala como confirmada por el usuario hasta verificarla directamente.

## Actualización visual · 6 de diciembre de 2026

Se diseñó el login y se añadieron tratamientos visuales específicos por vista/módulo, con responsive para móvil/tablet. `npm run build` terminó con código 0. Persisten advertencias de Browserslist y presupuesto SCSS; la revisión visual interactiva completa sigue pendiente. Detalles en [implementado](implementado.md) y [pendiente](pendiente.md).

## Tema visual multidispositivo · 6 de diciembre de 2026

Se añadió identidad cromática por módulo, fondos con acentos, animaciones cortas de entrada e interacción y ajustes responsive para teléfono/tablet/escritorio. Prettier, compilación Angular y diff check pasaron. Sigue pendiente validar visualmente cada ruta en tamaños y hardware reales; ver [implementado](implementado.md) y [pendiente](pendiente.md).

## Segunda pasada de pantallas · 6 de diciembre de 2026

Se completó la capa visual específica de login/auth, inventario, órdenes, compras, reportes, ventas, historial, PIN/seguridad, inicio y shell de `app.component`; compilación Angular correcta. La verificación física de resoluciones sigue pendiente. Más detalle en [implementado](implementado.md) y [pendiente](pendiente.md).

## Segunda pasada de vistas restantes · 6 de diciembre de 2026

Se diseñaron con estilos específicos catálogo, sucursales, caja, equipo y bitácora; build Angular terminó con código 0. Pendiente recorrido visual multidispositivo con datos reales. Detalles en [implementado](implementado.md) y [pendiente](pendiente.md).

## Estilos locales por carpeta · 6 de diciembre de 2026

El usuario señaló que solo veía cambios globales. Se añadieron ahora estilos/paletas en cada hoja local de `features`, `home`, `shared` y `app.component`; cada ruta figura como modificada desde su carpeta. Prettier, `git diff --check` y build pasaron. La inspección visual en dispositivo continúa pendiente. Véase [implementado](implementado.md) y [pendiente](pendiente.md).

## Composición azul, navy y verde · 6 de diciembre de 2026

Se añadieron lateral persistente filtrado por permisos para escritorio, dashboard colorido y acción de cobro verde; el lateral se adapta a tablet/teléfono y se excluye al imprimir. Build Angular pasó. Revisar permisos y tamaños en sesión real. Ver [implementado](implementado.md) y [pendiente](pendiente.md).

- [README general del proyecto](../README.md): instalación, configuración, plataformas y estructura.

## README detallado

Se amplió el README raíz con arquitectura, permisos, flujos de negocio, offline, impresión, migraciones, limitaciones y checklist de release. Se corrigieron instrucciones para el modo Electron basado en `POS_DIST`. Documentación únicamente; sin cambios de app ni recompilación.
