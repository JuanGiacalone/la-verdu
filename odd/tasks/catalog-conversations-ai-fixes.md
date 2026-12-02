# Catalog, conversations and AI reliability fixes
Branch: `dev` (already on the requested working branch). Delivery: `ask-on-risk`; local work-unit commits only, no push/PR. Runner: npm workspaces, Vitest, TypeScript and Biome; forecast ~900 authored lines across focused slices.

## Specs

S1. User: "importar .csv no anda, al importar debe respetar o unir los existentes" and later "El archivo nuevo a usar es products-laverdu". Use `products-laverdu.csv`, not the previous attachment, as the real import case. Accept its headerless UTF-8 43-column export (207 data rows), retain legacy headed/Latin-1 imports, preserve list-1 prices including zero, normalize `Peso`/`Unidad`, and merge/reimport without case-sensitive duplicates or unintended PLU/name merges. Surface row errors in the admin instead of only the console. Check: RED reproduction (`207` rows, `0` products, missing `Descripción`), parser regression cases and isolated database upsert/idempotency/conflict tests.

S2. User: "es mas podemos hacer o imprimir el pedidu el PLU del producto". Carry the imported PLU through product persistence and order print-job data, and show it in both printable preview and ESC/POS output. Check: importer, print-job and renderer tests with an exact PLU assertion.

S3. User: "El bot esta usando el codigo de sucursal en vez del nombre." Use the branch's descriptive `fullName`, not its `shortName` code, in customer-facing onboarding/derivation/start-of-day messages. Check: regression coverage for the displayed branch label.

S4. User: "Hay que trabajar sobre la seccion conversaciones, no actualiza en tiempo real, podria pedir que actualice cada 10 segundos,". Refresh the conversation list and the open conversation every 10 seconds without losing the operator's current selection or unsent reply. Check: deterministic timer/polling test and existing page checks.

S5. User: "No muestra los mensajes de la IA, tampoco manda los mensajes enviados a mano." Persist normal AI outbound messages so they appear in Conversaciones; make the admin manual reply actually send through WhatsApp and record the provider result; update inbound activity metadata used by the list. Check: outbound persistence, manual-send failure/success, inbound timestamp and API/page tests.

S6. User: "Me gustaria tener una ventana que me muestre los outputs de la IA o de la aplicacion en general, en la primera prueba me pidio los productos que queria pedir y despues no me respondio mas." Add an admin diagnostics view backed by the existing audit log, with redacted structured AI/application events. Handle parser/AI failures with a customer-visible fallback and a persisted diagnostic instead of silence; resume the existing `awaitingPickupTime` state instead of parsing that answer as a new order. Check: event recording/view, failure fallback and pickup-state continuation tests.

S7. User: "Ademas me pregunto mi nombre y no lo guardo en ningun lado aparentemente, me dijo \"Listo, undefined\"". Preserve onboarding context between steps, save the supplied name and never interpolate `undefined`. Check: complete onboarding flow assertions for the saved customer and exact final reply.

S8. User: "Tambien me gustaria preparar a la IA de alguna manera para que aprenda a contestar en base a chats ya existentes que voy a proveer pronto." Prepare the current prompt path to use the existing editable `agentNotes` as response guidance, so reviewed examples from the future chats can influence answers without claiming automatic training/fine-tuning. Actual learning from the real chats remains dependent on the user supplying them. Check: prompt test proving notes are included and catalog/current-message behavior remains intact.

## Tasks

T1 | S5-S6 | parent inline, shared diagnostic recorder foundation | done | RED missing module observed; GREEN 1 test + API typecheck; this work-unit commit.
T2 | S1-S2 | gentle-ai-worker, parallel disjoint catalog/PLU unit (several files and >100 lines) | in_progress | RED/GREEN pending; commit pending.
T3 | S4-S6 | gentle-ai-worker, parallel disjoint conversations/diagnostics unit (several files and >100 lines) | pending | RED/GREEN pending; commit pending.
T4 | S3,S6-S8 | gentle-ai-worker, parallel disjoint AI-flow/prompt unit (several files and >100 lines) | pending | RED/GREEN pending; commit pending.
T5 | S1-S8 | parent inline seam review, docs/help, focused spot checks and full suite | pending | commit pending.

## Log

L1. Original user request verbatim:

"importar .csv no anda, al importar debe respetar o unir los existentes, es mas podemos hacer o imprimir el pedidu el PLU del producto, adjunto te mando el .csv que contiene todo.


El bot esta usando el codigo de sucursal en vez del nombre.

Hay que trabajar sobre la seccion conversaciones, no actualiza en tiempo real, podria pedir que actualice cada 10 segundos, 

No muestra los mensajes de la IA, tampoco manda los mensajes enviados a mano.

Me gustaria tener una ventana que me muestre los outputs de la IA o de la aplicacion en general, en la primera prueba me pidio los productos que queria pedir y despues no me respondio mas.

Ademas me pregunto mi nombre y no lo guardo en ningun lado aparentemente, me dijo "Listo, undefined"

Tambien me gustaria preparar a la IA de alguna manera para que aprenda a contestar en base a chats ya existentes que voy a proveer pronto."

L2. User correction verbatim: "El archivo nuevo a usar es products-laverdu". S1 and T2 now target `products-laverdu.csv`; the old attachment is legacy-format coverage only.

L3. Explorer evidence: the new CSV has 207 headerless UTF-8 rows and 43 positional columns; the current importer assumes headers. Browser Latin-1-first decoding would corrupt its accents. Existing products are skipped by case-sensitive name matching; PLU is absent from schema and printing. AI outbound sends bypass message persistence; admin replies insert without WhatsApp sending; onboarding replaces context and loses the name; `awaitingPickupTime` is never resumed; parser failures only reach stdout; `agentNotes` is never included in prompts.

L4. Baseline reproduction observed with the real file: `npx tsx -e ...parseCsv/extractProducts...` returned `{ rows: 207, products: 0, errors: ["No se encontró la columna \"Descripción\" en el encabezado."] }`.

L5. T1 RED: `npm test -w @la-verdu/api -- test/diagnostics.test.ts` failed because `src/diagnostics.js` did not exist. GREEN after the minimal recorder: 1/1 test passed, API TypeScript passed, Biome and `git diff --check` passed. The recorder reuses `audit_log` and recursively redacts sensitive keys.
