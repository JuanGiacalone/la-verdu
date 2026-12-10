Objective: let the admin configure the printer target per branch, using the main app's .env as the default source.
Branch: dev. Delivery strategy: ask-on-risk. Test runner: `npm run typecheck`, `npm test`, `npm run test:integration -w @la-verdu/api`, `npx biome check`.

## Specs

S1. "Hagamos los commits necesarios y sigamos, el ABM deberia pisar o tomar/mostrar los datos de .env de la impresora" — Los commits ya se hicieron. El ABM debe poder pisar el valor de impresora que viene de `.env`, o tomarlo y mostrarlo como origen. Interpretación aceptada: `PRINTER_ADDRESS` y `PRINTER_PORT` de la app principal son defaults; `branch.printer_address` es override por sucursal; la UI muestra el valor efectivo y su origen.

S2. "El agente go no necesitaria ver estas .env, me refiero a las .env de la app principal" — No se modifica `apps/print-agent`, su `config.json`, Compose ni el instalador. Sólo API/admin y la configuración de la app principal.

S3. Opción elegida: "ABM local en sucursal" — Config guarda dirección/puerto en `branch.printer_address` y muestra los valores del install config como origen; no modifica el agente remoto todavía. Interpretación: el destino canónico se guarda como `tcp://host:port` o `usb`; vacío equivale a limpiar el override y volver al default.

## Tasks

T1 — S1-S2 — route: parent inline — status: done — Config de API: `PRINTER_ADDRESS`/`PRINTER_PORT` con defaults y validación; endpoint `/admin/printer-defaults`. Evidence: RED/GREEN en `config.test.ts` y `routes/printer-defaults.test.ts`; typecheck y Biome OK.
T2 — S1-S3 — route: parent inline — status: done — API branches: aceptar `printerAddress` nullable, normalizar/validar destino y limpiar con null. Evidence: `routes/printer-defaults.test.ts` 3/3.
T3 — S1-S3 — route: worker/admin — status: done — ConfigPage: selector de sucursal, alta/edición/limpieza del override y display de origen/efectivo. Evidence: RED/GREEN `printerConfig.test.ts` 6/6; admin 30/30; commit `e200e73`.
T4 — S1-S3 — route: parent — status: done — Verificación y commit. Evidence: root typecheck/test/build OK, integración API 74/74, Biome 15 archivos, `git diff --check` OK. API commit `95318df`, admin commit `e200e73`.

## Log

L1: "Hagamos los commits necesarios y sigamos, el ABM deberia pisar o tomar/mostrar los datos de .env de la impresora"
L2: "El agente go no necesitaria ver estas .env, me refiero a las .env de la app principal"
L3: Opción seleccionada: "ABM local en sucursal".
L4: Commits previos en `dev`: `8deea3f`, `8670cdb`, `fe40cfe`, `430f7eb`. Queda fuera el PDF untracked.
L5: T1 y T2 completados. La API lee `PRINTER_ADDRESS`/`PRINTER_PORT` de la app principal; no se tocó el agente Go.
L6: Feature cerrado. Slice boundary: `95318df..e200e73` más este documento; no se publicó ni se creó PR. Queda fuera el PDF untracked `docs/la-verdu-mini-server-tailscale-runbook.pdf`.
