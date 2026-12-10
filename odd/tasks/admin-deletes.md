Objective: make admin DELETE operations work end-to-end and rename the customer action to “Eliminar”.
Branch: dev. Delivery strategy: ask-on-risk. Test runner: `npm run typecheck`, `npm test`, `npm run test:integration -w @la-verdu/api`, `npx biome check`.

## Specs

S1. "Hay que trabajar en los DELETE de la app, desde la admin web no estan funcionando, me gustaria que digan Eliminar en ves de Suprimir tambien." — Los DELETE desde la admin web deben completarse y el botón de clientes debe decir «Eliminar» en vez de «Suprimir».

S2. Causa confirmada: `apiFetch` agrega `content-type: application/json` incluso a DELETE/POST sin body; Fastify 5 responde 400 `FST_ERR_CTP_EMPTY_JSON_BODY` antes del handler. Corrección: enviar el header sólo cuando hay body, preservando headers explícitos.

S3. Borrar un alias Elimina todos los aliases del producto y luego por texto global. Debe borrar sólo `(productId, textNormalized)`.

S4. Anonimizar cliente guarda `anon-<uuid>` en columnas `varchar(16)` con formato E.164, y busca la conversación con el teléfono ya reemplazado. Debe generar un E.164 sintético válido, capturar el teléfono original y anonimizar cliente y conversaciones de forma consistente.

## Tasks

T1 — S1-S2 — route: parent inline — status: done — `apiFetch` con headers correctos y tests. Evidence: RED/GREEN `apiClient.test.ts` 4/4; commit `d1f576c`.
T2 — S1,S3 — route: parent inline — status: done — DELETE de alias con scopes correctos y test de integración. Evidence: RED/GREEN `product-aliases.test.ts` 2/2; commit `770a481`.
T3 — S1,S4 — route: parent inline — status: done — Anonimización de cliente con E.164 sintético y test de integración. Evidence: RED/GREEN `customer-suppression.test.ts` 3/3; commit `770a481`.
T4 — S1 — route: parent inline — status: done — Texto «Eliminar» en clientes. Evidence: `CustomersPage.tsx`; commit `d1f576c`.
T5 — S1-S4 — route: parent — status: done — Verificación, revisión independiente y commit. Evidence: root typecheck/test/build OK, integración API 79/79, Biome 7 archivos, verifier PASS; commits `d1f576c`, `770a481`.

## Log

L1: "Hay que trabajar en los DELETE de la app, desde la admin web no estan funcionando, me gustaria que digan Eliminar en ves de Suprimir tambien."
L2: Feature cerrado con verificación independiente PASS. No se publicó ni se creó PR.
