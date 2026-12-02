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
