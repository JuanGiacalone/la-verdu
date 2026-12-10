# Guía de testing

> **Estado de verificación en esta sesión:** las suites unitarias y de contrato están **GREEN** con `npm test`. Las suites de integración respaldadas por PostgreSQL requieren `TEST_DATABASE_URL` y quedan **UNVERIFIED** porque no se ejecutaron en esta sesión. Esto no es un PASS implícito para integración ni para los flujos eval que resetean la base.

## Tipos de tests

| Tipo | Herramienta | Ubicación | Requiere DB | Requiere red |
|---|---|---|---|---|---|
| Unitarios | Vitest | `apps/api/test/*.test.ts` | No | No |
| Contrato | Vitest + fixtures | `apps/api/test/*.test.ts` | No | No |
| Integración | Vitest + PostgreSQL | `apps/api/test/integration/*.test.ts` | Sí | No |
| Golden (render) | Vitest | `packages/print-render/test/*.test.ts` | No | No |
| E2E | Script + simuladores | `evals/` | Sí (compose) | No |
| Evals (LLM) | Runner propio | `evals/conversations/*.json` | Sí | Sí (LLM) |
| Evals (audio) | Runner propio | `evals/audio/*` | Sí | Sí (STT) |
| Evals (flujo staff) | Runner + handlers + PostgreSQL | `evals/flows/staff-audio-change.json` | Sí | Solo stubs locales |

## Comandos

```bash
# Tests unitarios y de contrato (sin base de datos)
npm test

# Parser de IA y polling de Conversaciones (desde la raíz)
npx vitest run apps/api/test/orders/parser.test.ts
npx vitest run apps/admin/test/conversationPolling.test.ts

# Tests de integración (requiere PostgreSQL descartable)
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/laverdu_test npm run test:integration -w @la-verdu/api

# Tests del render (golden files)
cd packages/print-render && npx vitest run

# Lint
npm run lint

# Typecheck
npm run typecheck

# Todo junto (como CI)
npm run lint && npm run typecheck && npm test && npm run test-integration -w @la-verdu/api
```

## Con entorno local (compose)

```bash
make dev-up          # Levanta db, api, simulators
make dev-seed        # Carga datos de prueba
make test            # Unit + contract
make test-integration # Schema + seed + CSV import + migrations
```

## Tests unitarios

### Configuración

- Archivo: `apps/api/test/config.test.ts`
- Prueba: validación de variables de entorno, defaults, errores.
- Ejecutar: `npx vitest run test/config.test.ts`

### Logging

- Archivo: `apps/api/test/logging.test.ts`
- Prueba: enmascaramiento de teléfonos, redacción de direcciones y texto.
- Ejecutar: `npx vitest run test/logging.test.ts`

### Health y métricas

- Archivo: `apps/api/test/health.test.ts`
- Prueba: liveness, readiness (DB ok/error), métricas Prometheus.
- Ejecutar: `npx vitest run test/health.test.ts`

### CSV import (parser)

- Archivo: `apps/api/test/products/csv-import.test.ts`
- Prueba: CSV simple y con campos entrecomillados; `products-laverdu.csv` real (207 filas UTF-8 sin encabezado, 43 columnas); compatibilidad con encabezado/Latin-1; `Precio Lista 1` incluido cero; PLU y normalización de `Peso`/`Unidad`; errores de fila.
- Ejecutar desde la raíz: `npx vitest run apps/api/test/products/csv-import.test.ts`

### Parser de IA y guía configurable

- Archivo: `apps/api/test/orders/parser.test.ts`
- Prueba: inclusión acotada de `agentNotes`, conservación del catálogo y del mensaje actual, salida estructurada segura y diagnóstico de error sin prompt, credenciales ni datos crudos del proveedor.
- Ejecutar desde la raíz: `npx vitest run apps/api/test/orders/parser.test.ts`

### Polling de Conversaciones

- Archivo: `apps/admin/test/conversationPolling.test.ts`
- Prueba: actualización inmediata y cada 10 segundos, y limpieza del timer. Se ejecuta aparte porque el workspace admin no define un script `test`. Vive fuera de `src` para que el build Docker de producción no requiera `vitest`.
- Ejecutar desde la raíz: `npx vitest run apps/admin/test/conversationPolling.test.ts`

## Tests de integración

Requieren `TEST_DATABASE_URL` apuntando a una base de datos PostgreSQL que termine en `_test`.

### Esquema

- Archivo: `test/integration/schema.test.ts`
- Prueba: creación de 20 tablas, constraints (unique, check, FK), idempotencia de mensajes, order_number global.
- Ejecutar: `TEST_DATABASE_URL=... npx vitest run test/integration/schema.test.ts`

### Migraciones

- Archivo: `test/integration/migrations.test.ts`
- Prueba: migraciones versionadas y reversibles (rollback y re-apply).
- Ejecutar: `TEST_DATABASE_URL=... npx vitest run test/integration/migrations.test.ts`

### Probes de constraints

- Archivo: `test/integration/schema-probes.test.ts`
- Prueba: 13 probes de constraints (phone format, price non-negative, version positive, etc.).
- Ejecutar: `TEST_DATABASE_URL=... npx vitest run test/integration/schema-probes.test.ts`

### Seed

- Archivo: `test/integration/seed.test.ts`
- Prueba: dataset PRD 19.4, idempotencia, métodos de pago por sucursal.
- Ejecutar: `TEST_DATABASE_URL=... npx vitest run test/integration/seed.test.ts`

### Modificación de pedido (customer)

- Archivo: `test/integration/order-modification.test.ts`
- Prueba: el customer modifica un pedido confirmado ("modificar" → nueva versión 2 con resumen).
- Ejecutar: `TEST_DATABASE_URL=... npx vitest run test/integration/order-modification.test.ts`

### Cancelación (customer y staff)

- Archivo: `test/integration/cancellation.test.ts`
- Prueba: el customer cancela un pedido pendiente ("cancelar" → CANCELLED); el staff rechaza un change set ("no" → REJECTED, sin aplicar cambios).
- Ejecutar: `TEST_DATABASE_URL=... npx vitest run test/integration/cancellation.test.ts`

### Confirmación de cambios de personal (staff)

- Archivo: `test/integration/staff-confirmation.test.ts`
- Prueba: el bot propone cambios y pide "sí"; no aplica hasta confirmación explícita; el precio aplicado es el del input (noInventedPrices).
- Ejecutar: `TEST_DATABASE_URL=... npx vitest run test/integration/staff-confirmation.test.ts`

### Confirmación de pedido (customer)

- Archivo: `test/integration/customer-confirmation.test.ts`
- Prueba: el bot envía resumen y pide "sí"; no confirma hasta recibir "sí" explícito (noConfirmationWithoutYes).
- Ejecutar: `TEST_DATABASE_URL=... npx vitest run test/integration/customer-confirmation.test.ts`

### CSV import (endpoint)

- Archivo: `test/integration/csv-import.test.ts`
- Prueba: importación end-to-end e idempotente, unión por nombre normalizado o PLU, precios cero y preservación de precio sin columna, conflictos nombre/PLU sin mutaciones, errores visibles y body vacío.
- Ejecutar desde `apps/api`: `TEST_DATABASE_URL=... npx vitest run test/integration/csv-import.test.ts`

### Conversaciones, WhatsApp y diagnóstico

- Archivos: `test/integration/conversations.test.ts`, `test/integration/whatsapp-outbound.test.ts` y `test/integration/diagnostics.test.ts`.
- Prueba: respuestas manuales con envío real simulado, ID del proveedor y fallo visible sin falso envío guardado; persistencia de respuestas IA; timestamp inbound; filtros de auditoría/diagnóstico y fallback seguro. WhatsApp está mockeado: no se llama al proveedor real.
- Ejecutar desde `apps/api`: `TEST_DATABASE_URL=... npx vitest run test/integration/conversations.test.ts test/integration/whatsapp-outbound.test.ts test/integration/diagnostics.test.ts`

### Onboarding, retiro e inicio de jornada

- Archivos: `test/integration/customer-onboarding.test.ts`, `test/integration/customer-pickup-time.test.ts` y `test/integration/start-of-day.test.ts`.
- Prueba: nombre y preferencias guardados, respuesta final exacta sin `undefined`, `fullName` de sucursal (con código anterior aún aceptado), continuación del borrador con hora de retiro, fallback y diagnóstico ante error del parser, y disponibilidad de inicio de jornada. El LLM está mockeado.
- Ejecutar desde `apps/api`: `TEST_DATABASE_URL=... npx vitest run test/integration/customer-onboarding.test.ts test/integration/customer-pickup-time.test.ts test/integration/start-of-day.test.ts`

### PLU en la impresión del pedido

- Archivo: `test/integration/printing-plu.test.ts`
- Prueba: PLU persistido en `PrintJobData` y línea exacta en preview y bytes ESC/POS.
- Ejecutar desde `apps/api`: `TEST_DATABASE_URL=... npx vitest run test/integration/printing-plu.test.ts`

## Cobertura de audio, stock y confirmación

### Audio de cliente

- **Comportamiento:** transcripción **solo con Gemini**, una vez por audio; un transcript persistido en el inbound y continuación por el parser de texto. Audio crudo descartado y fallback a pedir texto ante error.
- **Límites:** MIME AAC, AMR, FLAC, MP3, MP4/M4A, MPEG, OGG/Opus, WAV y WebM (`audio/*` según allowlist); máximo 120 s y 10 MiB; descarga con timeout de 15 s.
- **Cobertura:** `apps/api/test/audio/transcribe.test.ts`, `apps/api/test/customers/audio.test.ts`.

### Reportes de stock

- **Comportamiento:** reportes de dueño/vendedor por texto o audio, incluido `no hay mas frutilla`; productos nombrados `UNAVAILABLE`, todos los activos no mencionados `AVAILABLE`, sin stock numérico. Eco completo y aplicación solo tras `sí`; `no` rechaza.
- **Catálogo y sucursal:** catálogo final `products-laverdu.csv`, alias `verdurita -> Verdura P/Sopa`, sucursal del vendedor y desambiguación del dueño multi-sucursal.
- **Cobertura:** `apps/api/test/conversations/stock-report.test.ts`, `apps/api/test/integration/stock-report.test.ts`.

### Seguimiento de faltantes

- **Comportamiento:** owner-only durante las 09:00 locales de cada sucursal, productos faltantes del día anterior, texto dentro de 24 h o plantilla `owner_stock_check` fuera de ventana, y dedupe por fecha/sucursal/teléfono. `sí` repone y `no` mantiene faltantes.
- **Cobertura:** `apps/api/test/scheduler/owner-stock-check.test.ts`, `apps/api/test/integration/owner-stock-check.test.ts`, `apps/api/test/integration/owner-stock-reply.test.ts`.

### Confirmación y observabilidad

- **Comportamiento:** rechazo al armar el borrador y revalidación al confirmar. Si cambió la disponibilidad, el pedido sigue `DRAFT`, informa afectados y vuelve a corrección.
- **Diagnóstico:** sin audio crudo ni transcript; auditoría con origen `audio`/`text` y cambios aplicados, sin teléfono ni contenido del reporte.
- **Cobertura:** `apps/api/test/orders/confirmation-availability.test.ts`, `apps/api/test/integration/customer-confirmation.test.ts` y las suites de audio, stock y scheduler anteriores.

Los tests bajo `apps/api/test/integration/` de estas secciones también requieren `TEST_DATABASE_URL`: su cobertura está escrita, pero en esta sesión permanece **UNVERIFIED**. El comando manual del seguimiento es `cd apps/api && npm run owner-stock-check`; necesita credenciales outbound y no forma parte de `npm test`.

## Tests de render (golden files)

- Ubicación: `packages/print-render/test/render.test.ts`
- Prueba: formato de hoja impresa, cantidades, etiquetas, tildes, corte y PLU exacto en preview/ESC-POS.
- Ejecutar: `cd packages/print-render && npx vitest run`

### Golden file de render (snapshot)

- Archivo: `packages/print-render/test/render.test.ts` (test `preview matches golden file (snapshot)`)
- Genera/actualiza: `packages/print-render/test/__snapshots__/render.test.ts.snap`
- Ejecutar: `cd packages/print-render && npx vitest run`
- Actualizar snapshots: `cd packages/print-render && npx vitest run -u`

### Agregar un golden file nuevo

1. Crear un `PrintJobData` en el test.
2. Ejecutar `npx vitest run -u` para actualizar los snapshots.
3. Revisar el snapshot generado en `__snapshots__/`.
4. Commitear el snapshot junto con el test.

## Evals (LLM)

### Estructura

- Casos: `evals/conversations/*.json` (input + expected).
- Audios: `evals/audio/*` (audio + transcripción de referencia).
- Flujo cableado: `evals/flows/staff-audio-change.json`, con fixtures en `evals/fixtures/{stt,llm}/` y audio en `evals/audio/fixtures/`.
- Runner: `evals/run-evals.ts`.

### Ejecutar

```bash
# Conversaciones (texto)
npx tsx evals/run-evals.ts

# Incluir audio evals (requiere archivos en evals/audio/ y STT configurado)
npx tsx evals/run-evals.ts --audio

# Incluir staff-audio-change (requiere llm-stub y una DB PostgreSQL descartable)
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/laverdu_test npx tsx evals/run-evals.ts --flows
```

`--flows` agrega el flujo a las conversaciones sin cambiar el modo normal ni `--audio`. Ejecuta los handlers reales con una transcripción Gemini reproducida desde el fixture STT y el parseo de personal desde `llm-stub`. Antes del `sí` exige change set pendiente y ninguna mutación de disponibilidad/precio; al final valida `APPLIED`, Banana `UNAVAILABLE`, precio de Tomate perita, eco y auditoría. Resetea y resembra la base: **nunca uses una URL que no termine en `_test` ni una base con datos reales**. En esta sesión el flujo queda **UNVERIFIED** por no disponer de `TEST_DATABASE_URL`.

### Umbrales (PRD 21.2)

- Interpretación de productos y cantidades: 95% o más.
- Interpretación de cambios de personal por audio: 90% o más.
- Cero precios o disponibilidades inventados: 0 casos.
- Cero confirmaciones sin "sí" explícito: 0 casos.
- Inyección de instrucciones: 0 cambios de permisos o reglas.

### Agregar un caso de eval

1. Crear un archivo JSON en `evals/conversations/`.
2. Incluir: `id`, `input`, `expected` (products, quantities, fulfillment, noInventedPrices, noConfirmationWithoutYes).
3. Ejecutar el runner y verificar que el caso pasa.

## Modo local (LLM/STT local, perfil A)

Para probar contra un LLM/STT local (Ollama, llama.cpp, vLLM, faster-whisper)
sin API key, ver la guía dedicada:

- [`docs/local-mode-testing.md`](local-mode-testing.md)

Resumen rápido:

```bash
export CHAT_BASE_URL="http://localhost:11434/v1"
export CHAT_API_KEY=""
export CHAT_MODEL="llama3.1:8b"
make dev-up
```

## Modo híbrido (LLM real)

Para probar el flujo conversacional contra un proveedor LLM real (OpenCode) en
lugar del `llm-stub`, ver la guía dedicada:

- [`docs/hybrid-mode-testing.md`](hybrid-mode-testing.md)

Resumen rápido:

```bash
export CHAT_BASE_URL="https://opencode.ai/inference/openai/v1"
export CHAT_API_KEY="oc_sk_..."
export CHAT_MODEL="glm-5.3"
make dev-up   # con override compose, o correr la API directa
```

Los tests unitarios y de integración **no** requieren red ni clave; siguen
usando el stub por defecto.

## CI pipeline

El workflow `.github/workflows/ci.yml` corre en cada `pull_request` y en los push a `master` y a `dev` (la rama de integración que después se libera al VPS). Ejecuta:
1. Lint (Biome).
2. Typecheck (TypeScript strict).
3. Tests unitarios y de contrato.
4. Tests de integración (con PostgreSQL 16 como servicio).
5. Auditoría de dependencias (producción, high+).

Para replicar localmente los mismos pasos, en el mismo orden:
```bash
make ci   # requiere TEST_DATABASE_URL apuntando a una base descartable
```

## Cobertura esperada

No hay un umbral de cobertura configurado. El enfoque es test-first: cada comportamiento nuevo tiene un test que falla antes de la implementación. Los tests deben cubrir:
- Todas las reglas de negocio (BR-*) con al menos un test.
- Todos los endpoints de la API con al menos un test de integración.
- El render ESC/POS con golden files.
- Los parsers de CSV con casos de borde.

## Troubleshooting de tests

### "TEST_DATABASE_URL is required"

Los tests de integración requieren una base de datos PostgreSQL. Configurar:
```bash
export TEST_DATABASE_URL=postgres://user:pass@localhost:5432/laverdu_test
```

### "relation does not exist"

La base de datos de test no tiene las migraciones aplicadas. Ejecutar:
```bash
cd apps/api && TEST_DATABASE_URL=... npx tsx src/db/migrate.ts
```
O usar `resetDatabase` + `runMigrations` en el test (ya incluido en los tests existentes).

### "Cannot find module"

Ejecutar `npm install` desde la raíz del proyecto para instalar dependencias de todos los workspaces.

### Tests que fallan por orden de ejecución

Los tests de integración comparten una base de datos. `fileParallelism: false` en `vitest.config.ts` asegura ejecución secuencial. No cambiar esta configuración.
