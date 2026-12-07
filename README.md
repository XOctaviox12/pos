# PuntoUno POS

Punto de venta multi-sucursal desarrollado con Angular e Ionic. Incluye vistas para ventas, catálogo, inventario, caja, compras, comandas/cocina, reportes, historial y administración de sucursales y equipo.

La interfaz comparte un tema adaptable: navegación lateral en escritorio, accesos por permiso y sucursal, paneles claros con indicadores de color y acciones verdes en el flujo de cobro. El proyecto también incluye objetivos de ejecución web, Android y escritorio con Electron.

## Estado

El repositorio contiene las pantallas y flujos descritos abajo, pero la preparación de una versión de producción requiere validar las migraciones y políticas RLS contra el proyecto Supabase, probar los recorridos en cada dispositivo y configurar el ambiente de producción. El último registro del repositorio confirma migraciones aplicadas hasta `20261214`; las migraciones `20261215`–`20261230` siguen pendientes de verificación remota. Consulta [estado/README.md](estado/README.md) antes de tocar la base de datos.

## Requisitos

- Node.js y npm compatibles con las versiones de Angular del proyecto.
- Acceso al proyecto Supabase correspondiente.
- Para Android: Android Studio y el SDK de Android.
- Para escritorio: Electron se ejecuta con el servidor de desarrollo en el puerto `8100`.

## Instalación y ejecución web

```bash
npm ci
npm start
```

`npm start` inicia Angular en su puerto de desarrollo predeterminado. Abre la URL local indicada por Angular CLI.

## Configuración de Supabase

El cliente lee la URL y la clave pública desde:

- `src/environments/environment.ts` para desarrollo.
- `src/environments/environment.prod.ts` para builds de producción.

Configura `supabaseUrl` y `supabaseAnonKey` con los valores del proyecto Supabase que corresponda. En el frontend solo debe usarse la clave pública/publishable (o anon); **nunca incluyas una clave `service_role`**. Las tablas y funciones deben quedar protegidas por RLS y permisos del servidor.

No guardes secretos privados en el repositorio. Revisa también que el ambiente de producción no apunte por error al proyecto de desarrollo antes de publicar.

`environment.ts` no se carga desde `.env`: los valores usados por Angular se importan durante la compilación desde `src/environments/`. `.env` está en `.gitignore`, pero crear ese archivo por sí solo no cambia la configuración de Supabase.

### Controles de seguridad

- Supabase Auth identifica al usuario; `AuthService` carga contexto, membresías y permisos.
- Los guards y el menú lateral mejoran la navegación; **RLS y las funciones SQL son la barrera real de acceso a datos**.
- Mantén el aislamiento por organización/sucursal al añadir tablas, consultas o RPC nuevas.
- En Electron, conserva `contextIsolation: true`, `sandbox: true` y `nodeIntegration: false`. Añade funciones IPC específicas en vez de exponer acceso genérico a Node o SQL.
- El token de PIN se deriva localmente mediante PBKDF2-SHA-256 según el flujo actual. No escribas un PIN legible en logs ni tablas.

## Base de datos y migraciones

Los archivos SQL están en `supabase/migrations/` y definen el esquema, permisos y funciones remotas. Antes de aplicar cambios:

1. Compara el historial de migraciones de Supabase con los archivos locales.
2. Revisa el SQL y el orden por nombre/fecha; varias funciones dependen de tablas creadas en migraciones previas.
3. Aplica únicamente las migraciones que falten y confirma cada resultado en la base remota.
4. Valida RLS, permisos, idempotencia y los flujos afectados con datos de prueba.

No vuelvas a ejecutar a ciegas una migración que pudo aplicarse parcialmente. El estado de las migraciones `20261215`–`20261230` no está confirmado en este checkout. Para errores ya identificados de comandas/traspasos, consulta [estado/pendiente.md](estado/pendiente.md).

### Familias de migraciones

| Prefijos              | Contenido aproximado                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------- |
| `20261119`–`20261123` | Esquema inicial, sincronización, integridad multi-tenant, PIN, roles y tipos de negocio               |
| `20261206`–`20261214` | Sucursales, equipo, bitácora, catálogo, venta, precios, ledger de inventario, caja y recepción básica |
| `20261215`–`20261221` | Impuestos, filtros de auditoría, cancelaciones, mínimos, proveedores y costo promedio                 |
| `20261222`–`20261226` | Comandas/cocina, cobro, pago dividido, traspasos y búsqueda remota                                    |
| `20261227`–`20261230` | Órdenes de compra, recepciones parciales, devoluciones y módulos por sucursal                         |

Antes de ejecutar SQL, compara el historial remoto, revisa dependencias y valida que no haya una ejecución parcial. El registro actual confirma por usuario el tramo hasta `20261214`; no significa que el servidor remoto se haya inspeccionado desde este checkout.

## Plataformas

### Android

El proyecto Android está en `android/` y usa Capacitor. Después de compilar la web:

```bash
npm run build
npx cap sync android
npx cap open android
```

La sincronización no sustituye compilar e instalar en un dispositivo. La cámara/lector, operación táctil, SQLite, impresoras y permisos deben validarse en hardware real.

### Electron

Electron en desarrollo carga `http://localhost:8100`. Inicia el servidor y Electron en terminales separadas:

```bash
npm run start -- --port 8100
```

```bash
npm run electron
```

Para abrir la ventana con el build de `www`, primero compila. `electron/main.js` carga `www/index.html` solo cuando `POS_DIST=1` o cuando la aplicación está empaquetada. En PowerShell:

```powershell
npm run build
$env:POS_DIST = '1'
npm run electron
```

En macOS/Linux:

```bash
npm run build
POS_DIST=1 npm run electron
```

El script `npm run electron:dist` ejecuta build y Electron; establece `POS_DIST=1` en la terminal antes de usarlo para evitar que Electron intente cargar el servidor `localhost:8100`.

La impresión ESC/POS y el cajón de efectivo dependen del sistema y del hardware; revisa [docs/hardware.md](docs/hardware.md).

### iOS

Capacitor está instalado, pero este checkout no contiene una carpeta/plataforma iOS inicializada. Debe añadirse y probarse en macOS/Xcode antes de considerar iOS listo.

## Módulos

| Área           | Funciones principales                                        |
| -------------- | ------------------------------------------------------------ |
| Acceso         | Inicio de sesión, permisos y PIN personal                    |
| Inicio         | Selector de negocio/sucursal y accesos habilitados           |
| Punto de venta | Búsqueda por texto/SKU, carrito, cobro y pagos divididos     |
| Catálogo       | Productos, categorías, impuestos e importación CSV           |
| Inventario     | Movimientos, mínimos y traspasos entre sucursales            |
| Comandas       | Captura de pedidos, cola de cocina, edición y cobro          |
| Caja           | Apertura, entradas/retiros, arqueo y cierre                  |
| Compras        | Proveedores, órdenes y recepción de mercancía                |
| Reportes       | Ventas, costos, utilidad estimada y valoración de inventario |
| Historial      | Recibos, cancelaciones y devoluciones parciales              |
| Administración | Sucursales, módulos por sucursal, equipo y bitácora          |

### Detalle de operación

- **Acceso e inicio:** el usuario inicia sesión con Supabase Auth. El shell carga negocios, sucursales y permisos, y permite cambiar el contexto activo. La navegación de escritorio solo presenta módulos habilitados y permitidos para la sucursal seleccionada.
- **Punto de venta:** búsqueda por texto, SKU/código, selección de productos, cantidades, impuestos configurados y pagos. La sucursal necesita una caja abierta para procesar el flujo normal de venta. El sistema contempla pagos divididos en línea y recibos.
- **Comandas/cocina:** captura de pedidos por sucursal, cola filtrable, edición versionada con autor/motivo e historial de cambios. El cobro puede enlazar pedido, venta, inventario y caja según RPC/migraciones instaladas.
- **Catálogo:** productos, SKU, código de barras, unidad y precisión, categorías, precios por sucursal e impuestos. El CSV acepta encabezados ES/EN, coma, punto y coma o tabulación; máximo 10 MB y 25,000 filas por importación. Los errores se reportan por fila.
- **Inventario:** ledger de movimientos en vez de sobrescribir historial; entradas, mermas, ajustes y conteos. Incluye niveles mínimos y traspasos entre sucursales con recepción parcial, idempotencia y registro de faltantes/daños.
- **Compras:** proveedores, borradores/órdenes, envío y recepciones parciales. Las recepciones registran movimientos de inventario y recalculan el costo conforme al método del esquema.
- **Caja:** apertura con fondo, movimientos de entrada/retiro, efectivo esperado, arqueo y cierre. El cierre debe resolver ventas offline locales pendientes; las operaciones de caja requieren conexión.
- **Historial y devoluciones:** consulta paginada, impresión de recibo, cancelación y devolución parcial. El stock y los importes se ajustan proporcionalmente. Los reembolsos de tarjeta/transferencia no los ejecuta una pasarela: requieren confirmación y referencia externa.
- **Reportes:** rangos de fecha, ventas, métodos de pago, artículos, costos y valor de inventario disponibles según datos y migraciones. La utilidad calculada es estimada a partir del costo registrado, no sustituye un sistema contable/fiscal.
- **Administración:** alta/edición de sucursales, configuración de módulos, clonación de configuración/precios (sin copiar existencias), miembros/roles y bitácora de auditoría.

## Modelo de negocio y permisos

La jerarquía funcional es **usuario → organización/negocio → membresía → sucursal → módulos habilitados**. Un usuario puede tener asignaciones en más de un negocio o sucursal. Los datos operativos se consultan en el contexto de la sucursal activa.

El guard de autenticación valida la sesión; los guards de ruta exigen permisos como `sales.create`, `inventory.view`, `cash.shift`, `orders.take`, `reports.view` o `branches.manage`. Algunas rutas requieren además el módulo activo de la sucursal. La barra lateral replica ese filtrado para la experiencia de usuario, pero **no reemplaza RLS ni la validación de permisos en las funciones SQL**.

Las sucursales pueden habilitar módulos distintos. Cuando se clona una sucursal, se copian la configuración y los precios según el flujo implementado, pero el inventario nuevo comienza vacío. Cambiar solo la visibilidad del enlace no concede acceso al backend.

## Flujos y consistencia de datos

### Venta

1. Seleccionar productos y precios de la sucursal activa.
2. Calcular cantidades, precisión, impuestos y total.
3. Validar caja y pagos; efectivo admite importe recibido y cambio. Los pagos divididos requieren conexión en el estado actual.
4. Registrar la venta mediante la operación transaccional configurada en Supabase, con detalle/precio y movimiento de inventario/caja según el flujo.
5. Mostrar el recibo y conservar el registro para historial, cancelación o devolución.

La identidad de la venta se conserva para soportar reintentos y evitar registrar doblemente ciertas operaciones. Precios, costos e impuestos tienen snapshots/versiones en las migraciones correspondientes.

### Inventario y traspasos

Los movimientos se agregan al ledger con cantidad, sucursal, referencia y motivo. Un traspaso reserva/retira origen y queda en tránsito; una o varias recepciones parciales acreditan destino. Los identificadores idempotentes permiten reintentar la misma recepción. Una cancelación parcial solo devuelve el saldo todavía en tránsito.

### Compras, costos y devoluciones

Las órdenes pueden recibirse por partes. Las compras alimentan el ledger y el costo promedio ponderado cuando está disponible. Las devoluciones impiden superar la cantidad aún retornable, revierten la parte de inventario que corresponda y distribuyen el reembolso entre medios originales. Un reembolso no monetario puede quedar pendiente hasta que el operador registre la referencia externa.

## Datos locales y límites del modo offline

El soporte offline es **parcial y distinto por plataforma/módulo**:

- El perfil temporal de usuario/sucursal/permisos tiene caché local con vencimiento documentado de 24 horas.
- Catálogo y ventas conservan datos/borradores pendientes mediante stores locales y cola de sincronización; el almacenamiento nativo utiliza la integración SQLite disponible en Android.
- Electron incluye persistencia local SQLite y operaciones IPC tipadas a través de `preload.js`; la ventana usa `contextIsolation`, sandbox y `nodeIntegration: false`.
- La web offline no tiene todavía el backend completo SQLite WASM/OPFS. Las operaciones administrativas, impuestos/tasas y pagos divididos requieren conexión; caja no permite registrar movimientos ni cerrar turno sin conexión.
- El cierre de caja bloquea ventas pendientes conocidas en el dispositivo actual; aún falta probar la conciliación entre varios dispositivos y los conflictos de servidor.

No se debe interpretar un mensaje de “guardado local” como confirmación del servidor. Antes de cerrar caja, cambiar de dispositivo o dar por conciliada una venta, revisa su estado de sincronización.

## Impresión y dispositivos

Electron implementa rutas de impresión ESC/POS por TCP y por impresora compartida de Windows, además de prueba de impresora/cajón. El historial puede imprimir recibos con el diálogo del sistema como alternativa. Los anchos contemplados son 58 mm y 80 mm. La configuración se conserva por sucursal/dispositivo según el flujo local.

No hay en este checkout validación física de cada modelo, Bluetooth móvil, apertura de cajón en hardware real, báscula ni lector serial. Los lectores USB HID suelen comportarse como teclado; hay un campo de búsqueda y atajos, pero aún se requiere probar el modelo y el flujo objetivo. Registra modelos y resultados en [docs/hardware.md](docs/hardware.md).

## Diseño de interfaz

- Escritorio: navegación lateral navy, filtrada por sucursal/permisos, con espacios de trabajo claros y acentos por módulo.
- Venta: catálogo visual con acentos verdes, panel de checkout separado y acción de cobro destacada.
- Inicio/reportes: tarjetas de módulos e indicadores con acentos azul, verde, ámbar y violeta.
- Móvil/tablet compacta: el lateral se oculta bajo 900 px; las rutas quedan accesibles desde Inicio y los encabezados de las páginas.
- Se usan transiciones cortas y se respeta `prefers-reduced-motion`.

La compilación no equivale a una revisión visual. Faltan pruebas manuales en 320/375 px, tablet vertical/horizontal, web y ventana Electron, además de estados de carga/error/vacío y teclado/táctil. Confirma los alcances en [estado/implementado.md](estado/implementado.md) y [estado/pendiente.md](estado/pendiente.md).

## Comandos útiles

```bash
npm run build       # Compila Angular para producción
npm run lint        # ESLint, typecheck E2E y formato
npm run test        # Pruebas unitarias y E2E
npm run test:unit   # Solo pruebas unitarias
npm run test:e2e    # Solo Playwright
```

La compilación actual termina correctamente con advertencias de Browserslist y presupuestos de estilos Angular. Las pruebas deben ejecutarse en el ambiente de desarrollo correspondiente; no se consideran sustituto de las pruebas de RLS, hardware o base de datos real.

### Qué verifica cada comando

- `npm run build`: compilación Angular para producción y detección de errores de plantilla/TypeScript/SCSS.
- `npm run lint`: ESLint, typecheck de los tipos de E2E y formato Prettier configurado en npm.
- `npm run test:unit`: suite unitaria mediante el builder de pruebas del proyecto.
- `npm run test:e2e`: flujos automatizados de Playwright; revisa `playwright.config.ts` para navegador/servidor esperado.
- `npm run electron`: abre Electron en modo de desarrollo, cargando `http://localhost:8100`.

El estado registrado indica que la última compilación pasó, con avisos de Browserslist y hojas de estilo que superan el presupuesto de advertencia de 2 kB. No se debe confundir un warning de presupuesto con una prueba de UI, ni un build exitoso con una validación contra Supabase.

## Arquitectura de la aplicación

La app usa componentes Angular standalone y carga las páginas por ruta. Las páginas tienen su propio HTML/SCSS y servicio de datos; `src/global.scss` conserva tokens y reglas compartidas para Ionic.

| Capa                   | Responsabilidad                                            | Archivos principales                                                       |
| ---------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------- |
| Arranque y rutas       | Shell, navegación, lazy loading y guards                   | `src/main.ts`, `src/app/app.component.*`, `src/app/app.routes.ts`          |
| Autenticación/contexto | Sesión, organizaciones, sucursales y permisos              | `src/app/core/auth/auth.service.ts`, `auth.guard.ts`, `supabase.client.ts` |
| Páginas de negocio     | Formularios, listas y acciones de cada módulo              | `src/app/features/<modulo>/*.page.*`                                       |
| Datos por módulo       | Consultas Supabase, RPC y validaciones de servicio         | `src/app/features/<modulo>/*.service.ts`                                   |
| Persistencia local     | Outbox, borradores y almacenamiento offline por plataforma | `src/app/features/catalog/*store.ts`, `src/app/features/sales/*store.ts`   |
| Diseño compartido      | Tokens, tema Ionic, estilos y directivas                   | `src/app/shared/`, `src/theme/variables.scss`, `src/global.scss`           |
| Backend                | Esquema, funciones RPC, permisos y RLS                     | `supabase/migrations/*.sql`                                                |
| Escritorio             | Ventana Electron, puente IPC, almacenamiento e impresión   | `electron/main.js`, `preload.js`, `localdb.js`, `printer.js`               |

### Rutas principales y permisos

Las rutas se definen en `src/app/app.routes.ts`. Casi todas las vistas requieren sesión, permiso y, cuando aplica, módulo habilitado en la sucursal activa.

| Ruta                         | Permiso de UI      | Módulo de sucursal         |
| ---------------------------- | ------------------ | -------------------------- |
| `/login`                     | Acceso público     | —                          |
| `/home`                      | Sesión             | —                          |
| `/sales`                     | `sales.create`     | `sales`                    |
| `/orders`                    | `orders.take`      | `orders`                   |
| `/kitchen`                   | `kitchen.view`     | `kitchen`                  |
| `/catalog`                   | `catalog.manage`   | `catalog`                  |
| `/inventory`                 | `inventory.view`   | `inventory`                |
| `/cash`                      | `cash.shift`       | `cash`                     |
| `/purchases`                 | `purchases.manage` | `purchases`                |
| `/reports`, `/sales-history` | `reports.view`     | `reports`, `sales-history` |
| `/branches`                  | `branches.manage`  | —                          |
| `/team`                      | `users.manage`     | `staff`                    |
| `/audit`                     | `audit.view`       | `audit`                    |
| `/pin`                       | Sesión             | —                          |

La tabla describe guards del cliente. La base de datos debe comprobar RLS y permisos por separado; no uses la visibilidad del menú como control de seguridad.

## Limitaciones conocidas

El proyecto es una implementación en desarrollo; esta lista evita confundir código local con capacidades verificadas en producción:

- La funcionalidad disponible tras perder conexión depende del módulo y la plataforma. La web no tiene aún el almacenamiento offline integral SQLite WASM/OPFS ni una consola completa para resolver todos los conflictos del outbox.
- Los pagos divididos requieren conexión. Caja no registra movimientos ni permite cerrar el turno offline.
- Los reembolsos de tarjeta/transferencia se completan manualmente fuera del POS y se documenta la referencia; no existe integración directa con una terminal/pasarela.
- Las migraciones desde `20261215` hasta `20261230` necesitan comparar/aplicar/validar en el Supabase real. La historia local dice que solo se confirmó hasta `20261214`.
- No está terminado el manejo de recetas, modificadores, combos, mesas y todos los flujos por giro comercial.
- iOS no tiene proyecto nativo generado en este checkout. Android compila, pero falta validar instalación, impresoras y escáner en dispositivos objetivo.
- Los métodos de impresión, el cajón, el lector y la sincronización concurrente no sustituyen una prueba en hardware y red reales.
- El último build presenta warnings de Browserslist y presupuestos SCSS; no son errores de compilación, pero deben tratarse antes de release.

Para el desglose de tareas, errores de migración y verificaciones recientes, la fuente principal es [estado/pendiente.md](estado/pendiente.md).

## Estructura

```text
src/
├─ app/
│  ├─ core/auth/               AuthService, guards, cliente Supabase y contexto
│  ├─ features/
│  │  ├─ auth/                  Inicio de sesión
│  │  ├─ branches/              Sucursales y configuración por sucursal
│  │  ├─ staff/                 Usuarios, membresías y roles
│  │  ├─ catalog/               Productos, categorías, impuestos, importación y stores locales
│  │  ├─ sales/                 POS, pagos, borradores y persistencia local
│  │  ├─ orders/                Comandas, cola de cocina y cobro
│  │  ├─ inventory/             Ledger, mínimos y traspasos
│  │  ├─ cash/                  Turnos, movimientos y arqueo
│  │  ├─ purchases/              Proveedores, órdenes y recepciones
│  │  ├─ reports/                Indicadores y exportación disponible
│  │  ├─ sales-history/          Recibos, anulaciones y devoluciones
│  │  ├─ audit/                  Bitácora de actividad
│  │  └─ security/               PIN personal
│  ├─ home/                     Inicio, negocio y sucursal activa
│  └─ shared/                   Directivas y tokens de diseño
├─ theme/                       Variables de Ionic
└─ global.scss                  Tema, componentes globales y responsive
supabase/migrations/            Esquema, funciones RPC, índices y políticas
electron/                       Ventana, IPC, SQLite local e impresión ESC/POS
android/                        Proyecto Android de Capacitor
docs/                           Notas y plantilla de validación de hardware
estado/                         Registro de implementado, pendiente y verificaciones
```

Los módulos Angular se cargan bajo demanda desde `src/app/app.routes.ts`. Cada módulo de `features/` separa página (`*.page.html/.ts/.scss`) y servicio (`*.service.ts`); los stores locales de catálogo y ventas son específicos a esos flujos.

## Secuencia recomendada para desarrollar una función

1. Definir si la operación pertenece a organización o sucursal y qué permisos necesita.
2. Actualizar migración SQL, restricciones, índices, RPC y RLS si cambia persistencia; comparar el historial remoto antes de aplicar.
3. Implementar validación/operación en el servicio de la feature, no solo en el template.
4. Añadir estados de carga, error, éxito, vacío, reintento y operación pendiente.
5. Si debe funcionar offline, definir almacenamiento, idempotencia, conflicto y sincronización explícitamente.
6. Actualizar diseño responsive, barra lateral/permisos y estos documentos de estado.
7. Compilar y ejecutar tests relevantes; luego probar permisos, RLS y operaciones en Supabase de pruebas.

## Checklist mínimo para release

- Ambiente de producción y URLs correctos en configuración Angular.
- Migraciones verificadas, RLS probada con roles y sucursales aisladas.
- Build/lint/tests ejecutados desde CI; sin error de presupuesto de estilos.
- Flujos online/offline, reintentos, devoluciones, pagos, arqueo y concurrencia verificados.
- Instaladores Android/Electron probados en hardware real; impresión y cajón validados.
- Backups, observabilidad, manejo de errores, retención de auditoría y rollback documentados.
- Revisión visual y accesibilidad en móvil, tablet y escritorio, incluyendo movimiento reducido.

## Documentación del proyecto

- [Estado resumido](estado/README.md)
- [Trabajo implementado](estado/implementado.md)
- [Pendientes y validaciones](estado/pendiente.md)
- [Notas de hardware](docs/hardware.md)
