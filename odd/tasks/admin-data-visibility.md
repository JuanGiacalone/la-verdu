Objective: show useful business data instead of raw UUIDs in Clientes, Inicio, Impresión and Conversaciones.
Branch: dev (default is origin/master). Delivery strategy: ask-on-risk. Test runner: `npm test`, `npm run test:integration -w @la-verdu/api`, `npm run typecheck`, `npx biome check`.

## Specs

S1. `clientes - falta la direccion que es clave, la columna consentimiento no.png` — En Clientes, la dirección del cliente debe estar visible como dato clave; la columna Consentimiento debe dejar de ocupar ese lugar. Interpretación: reemplazar la columna Consentimiento por Dirección, usando `addressText`, con `—` cuando no haya dato. Check: `apps/admin/test/` coverage plus typecheck; inspección de `CustomersPage.tsx`.

S2. `vista inicio - en los pedidos recientes al usuario no le interesa el uuid del cliente sino que el nombre, direccion sucursal y estado..png` — En Pedidos recientes de Inicio, reemplazar el UUID del cliente por su nombre, y mostrar dirección, sucursal y estado. La dirección puede ser la snapshots del pedido o, si falta, la dirección registrada del cliente. Check: resolver clientes/sucursales por ID y renderizar nombre, dirección, sucursal y estado; ordenar los pedidos por fecha descendente para que "recientes" sea cierto.

S3. `vista Impresion que el pedido tenga datos del usuario y direccion y que se agregue el uuid en un desplegable o algo.png` — En Impresión, cada job debe mostrar datos del usuario y dirección; el UUID debe ir en un desplegable o similar, no como texto principal. Check: usar `previewText` y el mapa de sucursales ya cargado; el UUID queda disponible al desplegar.

S4. `optimizar conversaciones.png` — Optimizar la vista Conversaciones. Defectos confirmados en el árbol de trabajo actual: la bandeja sigue mostrando teléfono como título aunque `customerName` llega en la lista; la búsqueda no incluye ese nombre; al abrir el detalle se pierde `customerName` porque el endpoint de detalle no lo devuelve; "Pedidos recientes" sigue siendo un placeholder aunque ya existe un pedido asociado cacheado; la hora de la fila usa `lastInboundAt` aunque el preview peut ser un mensaje saliente más reciente. Check: corregir esos puntos sin romper el resaltado, polling y selección existentes.

## Tasks

T1 — S1 — route: parent inline — status: done — Clientes: reemplazar Consentimiento por Dirección. Evidence: `CustomersPage.tsx` columna Dirección con `addressText ?? —`; Biome, typecheck y admin 16/16.
T2 — S2 — route: worker/admin — status: done — Inicio: enriquecer Pedidos recientes y orden descendente. Evidence: RED/GREEN en `dashboard.test.ts`; typecheck y admin 21/21 en el worker, 24/24 integrado.
T3 — S3 — route: worker/admin — status: done — Impresión: mostrar cliente/dirección y UUID desplegable. Evidence: RED/GREEN en `printingView.test.ts` (3/3); 24/24 integrado.
T4 — S4 — route: worker/admin — status: done — Conversaciones: nombre en bandeja/búsqueda/detalle, pedido cacheado y hora del último mensaje. Evidence: RED/GREEN admin 13/13 e integración 3/3; 24/24 y 74/74 integrados.
T5 — S1-S4 — route: parent — status: done — Verificación completa y cierre. Evidence: root typecheck/test/build OK; integración API 74/74; Biome en 13 archivos y `git diff --check` OK.

## Log

L1: "Analiza los nombres de cada imagen donde encontraras los defectos\n\nWait\n\nen el Desktop/mejoras laverdu vas a encontrar los nombres de los archivos con las mejoras a realizar"
L2: Selección del usuario: "Visualización de datos primero".
L3: Exploración read-only: Clientes e Impresión no necesitan backend; Inicio puede resolver clientes/sucursales con endpoints existentes pero `/admin/orders` ordena ascendente; Conversaciones ya trae `customerName`/`lastMessage` en la lista, pero el detalle no y el pedido cacheado no se renderiza.
L4: T1 completado y verificado. Sin commit: el árbol tiene cambios previos no confirmados de otras tareas pequeñas.
L5: T2-T5 completados. Todos los workers reportaron RED antes del fix y GREEN después. No se hizo commit para no mezclar este feature con los cambios previos ya presentes en el árbol.
