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

T1 | S5-S6 | parent inline, shared diagnostic recorder foundation | done | RED missing module observed; GREEN 1 test + API typecheck; commit `6d11825`.
T2 | S1-S2 | gentle-ai-worker + independent verifier (Risk item 1) | done | GREEN 15 parser + 14 DB + 17 renderer tests, independent PASS; commits `0506fc4` + `0c15508`.
T3 | S4-S6 | gentle-ai-worker + parent polling test | done | GREEN 10 focused API + 15 regression + 1 polling tests, admin build; commit `6a867f0`.
T4 | S3,S6-S8 | gentle-ai-worker + parent database verification | done | Parser 3/3 + integration 7/7 GREEN; commit `5a28108`.
T5 | S1-S8 | gentle-ai-worker (context backstop), docs/help and full suite; parent spot check | done | 81 unit + 58 integration + polling, typecheck/build/lint GREEN; commit `e35726e`.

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

L6. T1 commit `6d11825eb16501413c9a75c040e4d8883599b418`. Native ASSESS from base `e8b0a0082b1ff6a840b81723b015ba7ad462b880`: medium, 128 lines, `reviewDue=false`, reason `under_budget`; the pending review boundary remains `e8b0a0082b1ff6a840b81723b015ba7ad462b880`. Commit tooling noted that `dev` already contained 43 commits/5571 authored lines over `origin/master` before this feature; publishing is not authorized and `ask-on-risk` remains recorded.

L7. Parallel writers returned. Workspace ASSESS with Risk item 1 escalation selected writer self-verification plus an independent verifier; native workspace assessment was unavailable because untracked paths required explicit selection, so no native tier was inferred. T2 initially lacked DB proof (`ECONNREFUSED 127.0.0.1:5433`). Parent created a disposable PostgreSQL instance under `/tmp`; T2 then passed 15 parser, 14 database/migration and 17 renderer tests plus API/admin typechecks. Parent added a RED/GREEN regression proving that a CSV without a price column cannot erase an existing price, and updated migration rollback coverage for 0008. Independent `gentle-ai-verify` returned PASS for S1/S2 with no blockers or unrun T2 checks, including real API import/reimport (205 inserted + 2 merged, then 207 merged), populated-schema migration/rollback, exact PLU rendering and conflict immutability.

L8. T2 commits: `0506fc4` (catalog/PLU, 770 insertions including the real CSV and its tests; one coherent data/print unit, independently verified rather than split by size) and `0c15508` (CSV mode corrected from executable to 100644 after native assess flagged it). Committed ASSESS over T1+T2 was high with `reviewDue=true` from Risk item 1. Unrelated untracked files were excluded from inspection. Native review outcome: `consent-declined-this-candidate`, `lineage_created=false`; no native approval or retry is claimed. Next candidate boundary: `0c15508`.

L9. T3 parent spot check passed 10/10 focused API tests. A dedicated polling test observed RED (missing helper), then GREEN: immediate refresh, 10-second interval and cleanup. Admin typecheck and production build passed; API/admin TypeScript is clean after parallel writes. No real WhatsApp calls were made. A real browser session remains unverified because no browser/DOM runner is installed; no dependency was added. Risk: none after deterministic polling and API regression coverage; requested manual-send behavior is the intended contract change.

L10. T3 commit `6a867f0` (one coherent conversation/outbound/diagnostics unit with tests; 834 insertions, not split by size alone). Committed ASSESS from `0c15508`: medium, 869 lines including task evidence, `reviewDue=false`, reason `under_budget`; pending review boundary remains `0c15508`. T4 initially had only parser proof because the DB was unavailable. With disposable PostgreSQL, parent observed 3/3 parser and 7/7 integration tests passing, covering exact saved name/final reply, branch fullName with legacy code input, pickup continuation, parser fallback and start-of-day behavior. Parent added RED/GREEN proof that diagnostics include the structured parser output without raw user prompts or credentials. Risk: none; parser exports remain backward compatible.

L11. T4 commit `5a28108` (856 insertions, one coherent AI-state/prompt unit with integration coverage). Combined T3+T4 ASSESS from `0c15508`: medium, 1849 lines, `reviewDue=false`, reason `under_budget`; no native review was started and the pending boundary remains `0c15508`. Context backstop fired at final seam/docs work, so T5 is delegated as a bounded docs/checks unit; parent retains integration fixes, task evidence and delivery decisions.

L12. T5 docs/checks worker completed S1-S8 documentation in `README.md` and `docs/testing-guide.md`, explicitly distinguishing agentNotes guidance from automatic training. Full observed GREEN: 81 unit/contract tests, 58 integration tests in 16 files, polling 1/1, all-workspace typecheck and build, lint (219 files; two pre-existing design HTML specificity warnings), and `git diff --check`. Parent spot check repeated `npm test`: 81/81 passed. Workspace ASSESS after the docs writer could not obtain a native tier because the unrelated untracked PDF needed explicit selection; its plan kept writer self-verification and no independent verifier (Risk: none). Not automatically verified: interactive browser behavior, real WhatsApp/LLM delivery and physical printing; providers were mocked and ESC/POS bytes asserted. No push/PR/deploy performed.

L13. T5 commit `e35726e`. Final committed ASSESS from `0c15508` over conversations + AI + docs: medium, 1918 lines, `reviewDue=false`, reason `under_budget`; no additional native review was started. Feature implementation and all runnable authorized checks are closed. Risk for the docs-only closure: none.
