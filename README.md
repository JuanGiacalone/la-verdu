# La Verdu

Asistente de WhatsApp para fruterías y verdulerías: pedidos por texto o audio, disponibilidad y precios por sucursal, e impresión de cada pedido en la sucursal que lo prepara.

La especificación completa está en [`PRD.md`](PRD.md). El seguimiento de implementación está en `odd/tasks/la-verdu-mvp.md`.

## Requisitos

- Node.js 22 (`.nvmrc`).
- Podman con rootless funcionando, `docker-compose` (compose v2+) y `make`.
- PostgreSQL 16 para los tests de integración. El stack local lo levanta el compose.

En Linux, podman rootless necesita el paquete `uidmap` (`newuidmap`, `newgidmap`) y una política de imágenes en `~/.config/containers/policy.json`.

## Puesta en marcha

```bash
npm install
make dev-up        # db, api, printer-sim, whatsapp-sim, llm-stub, stt-stub
make dev-seed      # sucursales, personal, catálogo y métodos de pago de prueba
make test          # tests unitarios y de contrato (sin base de datos)
make test-integration   # esquema y seed contra laverdu_test (requiere dev-up)
make evals         # suite de evals del asistente contra los stubs (requiere dev-up)
```

Comprobaciones rápidas:

```bash
curl localhost:3000/health/ready     # {"status":"ready",...}
make dev-sim-msg FROM=+5491100000201 TEXT=hola
make dev-printouts                   # impresiones simuladas en .dev/printouts/
```

## Evals del asistente (PRD 21.2)

`make evals` ejecuta tres familias de casos con los stubs del compose (requiere `make dev-up`):

| Familia | Directorio             | Qué verifica                                                                                                                                                             |
| ------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Parse   | `evals/conversations/` | interpretación de pedidos de cliente (productos, cantidades, modalidad)                                                                                                  |
| Audio   | `evals/audio/`         | transcripción (STT) + interpretación del texto transcrito                                                                                                                |
| Flujos  | `evals/flows/`         | guardrails de punta a punta sobre la base real: BR-01 (confirmación explícita), BR-02 (precios no inventados), BR-07 (eco antes de aplicar) e inyección de instrucciones |

En modo stub, `llm-stub`/`stt-stub` reproducen respuestas grabadas de `evals/fixtures/{llm,stt}/` según el caso (`model: fixture:<nombre>`). Para medir la precisión real contra un proveedor: `make evals-hosted` (requiere `CHAT_API_KEY` y las variables `CHAT_*`/`STT_*`).

```bash
# Conversaciones
npx tsx evals/run-evals.ts

# Conversaciones + audio STT/parser (modo existente)
npx tsx evals/run-evals.ts --audio

# Conversaciones + flujo staff-audio-change (requiere llm-stub y DB descartable)
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/laverdu_test npx tsx evals/run-evals.ts --flows
```

`--flows` ejecuta `evals/flows/staff-audio-change.json` contra los handlers reales: reproduce el transcript de Gemini desde el fixture STT, usa el fixture en `llm-stub` y verifica que nada se aplique antes del `sí`. No sustituye ni modifica los modos de conversaciones y `--audio`.

Umbrales (PRD 21.2): interpretación de cliente ≥ 95%, cambios de personal por audio ≥ 90%, y tolerancia cero para BR-01, BR-02, BR-07 e inyección. Los flujos resetean y resembran `TEST_DATABASE_URL` por caso: nunca apuntarlo a una base con datos reales.

## Personalización del negocio

La instancia se adapta a cada negocio configurando estos datos (no hay valores fijos en el código):

| Dato                              | Dónde se carga                           | Variable de entorno (seed)                        |
| --------------------------------- | ---------------------------------------- | ------------------------------------------------- |
| Nombre del negocio                | Admin → Configuración del negocio o seed | `BUSINESS_NAME` (default "La Verdu")              |
| Nombre del dueño                  | Admin → Configuración del negocio o seed | `BUSINESS_OWNER_NAME` (default "Dueño de prueba") |
| Teléfono del negocio              | Admin → Configuración del negocio o seed | `BUSINESS_PHONE`                                  |
| Dirección del negocio             | Admin → Configuración del negocio o seed | `BUSINESS_ADDRESS`                                |
| Sucursales                        | Admin → Sucursales                       | (seed: `CENTRO`, `NORTE`)                         |
| Personal y roles                  | Admin → Personal                         | (seed: dueño + 2 vendedores)                      |
| Productos y precios de referencia | Admin → Catálogo o importación CSV       | (seed: 5 productos)                               |
| Métodos de pago por sucursal      | Admin → Métodos de pago                  | (seed: 4 métodos)                                 |
| Horarios de atención              | Admin → Sucursales                       | (seed: ver PRD 19.4)                              |

Para crear una instancia para otro negocio:

```bash
BUSINESS_NAME="Mi Verdulería" BUSINESS_OWNER_NAME="Juan Pérez" make dev-seed
```

Después, ajustá sucursales, personal, productos y horarios desde el admin (`/admin`). El asistente usa el nombre del negocio desde la tabla `business` (campo `name`) en sus mensajes.

## Operación del catálogo, pedidos y conversaciones

### Catálogo e impresión

- **Admin → Catálogo** importa `products-laverdu.csv`: 207 productos en UTF-8, sin encabezado y con 43 columnas. También acepta los exports anteriores con encabezado y Latin-1. Conserva `Precio Lista 1` (incluido el precio cero), normaliza `Peso`/`Unidad` y une reimportaciones por nombre normalizado o PLU, sin duplicar por diferencias de mayúsculas o tildes.
- Los errores de fila y los conflictos se muestran en el admin. Si el nombre y el PLU identifican productos existentes diferentes, la fila se rechaza sin modificar ninguno.
- El PLU importado acompaña al producto hasta el pedido y aparece tanto en la vista previa imprimible como en la salida ESC/POS.

### Audio de clientes

- Los pedidos y las modificaciones enviados como audio se transcriben **solo con Gemini** y después siguen el mismo parser de texto. Se hace una sola transcripción por audio y se persiste un único transcript en el mensaje inbound; el audio crudo no se conserva.
- Se aceptan los MIME `audio/aac`, `audio/amr`, `audio/flac`, `audio/mp3`, `audio/mp4`, `audio/mpeg`, `audio/ogg`, `audio/opus`, `audio/wav`, `audio/wave`, `audio/webm`, `audio/x-m4a` y `audio/x-wav`. El límite es **120 segundos** y **10 MiB**, con timeout de descarga de 15 segundos. Si los metadatos o el archivo no son válidos, vence la descarga o falla la transcripción, el bot pide el pedido por texto; no cambia de proveedor de STT.

### Reportes de stock del dueño y vendedores

- El dueño y los vendedores pueden reportar disponibilidad por **texto o audio**, sin stock numérico. Por ejemplo, `no hay mas frutilla` marca Frutilla como `UNAVAILABLE` para la sucursal y fecha de negocio; todos los productos activos no mencionados quedan `AVAILABLE`.
- Antes de aplicar, el bot muestra el change set completo y exige `sí` explícito; `no` lo rechaza sin aplicar. La aplicación queda auditada con origen `audio` o `text`. Los vendedores usan su sucursal asignada y un dueño con varias sucursales debe indicar cuál.
- El catálogo final es **`products-laverdu.csv`**. Los nombres y aliases salen de ese catálogo activo; en particular, `verdurita` resuelve a **`Verdura P/Sopa`**.

### Seguimiento de faltantes a las 9 h

El job consulta, por sucursal, los productos `UNAVAILABLE` o `PENDING_CHECK` del día anterior y pregunta **solo al dueño** si ya volvieron. La respuesta `sí` los marca `AVAILABLE`; `no` los mantiene `UNAVAILABLE`.

```bash
cd apps/api
npm run owner-stock-check
```

- Cada sucursal se procesa durante su hora local **09:00**, según su timezone y con `TZ_APP` como fallback.
- Si el último inbound del dueño está dentro de la ventana de **24 horas** de WhatsApp, se envía texto. Fuera de esa ventana se usa una plantilla aprobada por Meta.
- La deduplicación es por `(business_date, branch_id, owner_phone)`: una segunda ejecución para la misma fecha, sucursal y dueño no reenvía el recordatorio.

### Disponibilidad al confirmar un pedido

Se conserva el rechazo de productos no disponibles al armar el borrador y se vuelve a validar disponibilidad cuando el cliente confirma. Si un producto pasó a `UNAVAILABLE` o `PENDING_CHECK` entre ambos pasos, el pedido **permanece `DRAFT`**, no incrementa el contador del cliente y vuelve a corrección indicando los afectados.

### Observabilidad de audio y stock

Los diagnósticos registran resultado, MIME, duración, tamaño y motivos de error, pero **no audio crudo ni transcript**. La auditoría de cambios registra el origen y la disponibilidad aplicada, sin teléfono ni contenido del reporte. El seguimiento registra envío, canal (`text`/`template`) y errores acotados, con una clave deduplicada sin PII.

### Cron de producción y plantilla de Meta

`infra/compose/prod.yml` declara el servicio `owner-stock-check`: cron lo ejecuta **cada hora** con `node apps/api/dist/src/scheduler/owner-stock-check.js`, y el job decide si cada sucursal está en su hora 09:00. El servicio usa la imagen del API, la misma base y `TZ_APP`; no es un segundo scheduler dentro del API.

Fuera de la ventana de 24 h se requiere una plantilla de WhatsApp **aprobada por Meta**, llamada `owner_stock_check` por defecto y configurable con `WHATSAPP_OWNER_STOCK_TEMPLATE`. Su cuerpo debe tener exactamente estos dos parámetros:

```text
Ayer faltaron estos productos en {{1}}:
{{2}}

¿Ya volvieron a estar disponibles? Respondé sí o no.
```

- `{{1}}`: nombre completo de la sucursal.
- `{{2}}`: productos faltantes, separados por comas.
- `WHATSAPP_TEMPLATE_LANGUAGE` selecciona el idioma (`es_AR` por defecto).

La entrada de cron queda documentada y versionada, pero **la publicación de la plantilla, el deploy y el reinicio de producción no están autorizados por este cambio y no se ejecutaron**.

### Conversaciones y diagnóstico

- **Conversaciones** vuelve a cargar la lista y la conversación abierta cada 10 segundos, conservando la selección y el texto de respuesta aún no enviado. Los mensajes normales de la IA quedan guardados y visibles; una respuesta manual se envía por WhatsApp y recién después se guarda con el ID del proveedor. Si el envío falla, el admin muestra el error y no registra un envío exitoso.
- La actividad inbound actualiza la fecha usada por la lista. **Diagnóstico y auditoría** permite filtrar por entidad/acción y revisar eventos estructurados de IA y de la aplicación. Las salidas del parser y los errores se registran de forma acotada y redactada, sin prompts crudos ni credenciales; ante un fallo de procesamiento, el cliente recibe una respuesta de contingencia en lugar de silencio.
- Si un pedido de retiro ya estaba esperando la hora, esa respuesta continúa el mismo borrador y pide confirmación, sin interpretarla como un pedido nuevo.

### Alta de clientes y guía de la IA

- El alta conserva el nombre entre pasos, lo guarda en el cliente y muestra el `fullName` descriptivo de la sucursal (no el código `shortName`) en onboarding, derivación e inicio de jornada. La respuesta final usa el nombre cargado, nunca `undefined`.
- El campo editable **`agentNotes`** de **Configuración** se incorpora como guía acotada al prompt, sin reemplazar el catálogo ni el mensaje actual. Cuando se provean chats reales, se podrán revisar ejemplos y destilar manualmente reglas o respuestas preferidas en ese campo. **No hay aprendizaje automático ni fine-tuning**, y todavía no se suministraron esos chats.

## Estructura

```
apps/api/           backend TypeScript (Fastify, Drizzle, PostgreSQL)
apps/admin/         panel de administración (I1)
apps/print-agent/   agente de impresión en Go (I4)
packages/           dominio, mensajes y render de impresión (se agregan por iteración)
infra/compose/      stack local de desarrollo y perfil en sitio (I7)
infra/simulators/   WhatsApp, impresora, LLM y STT simulados
odd/tasks/          seguimiento de la feature (ODD)
PRD.md              especificación del producto
```

## Convenciones

- Código, identificadores, tests y commits en inglés. Textos del producto (asistente, hoja impresa) en español rioplatense, según `PRD.md` secciones 14 y 24.
- Commits con Conventional Commits, sin atribución de IA.
- Los datos personales nunca aparecen en claro en logs: los teléfonos se enmascaran y las direcciones se redactan.
- Las credenciales de `infra/compose/dev.yml` son solo de desarrollo. Los secretos reales nunca se commitean.
