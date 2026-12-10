Objective: move Sucursales and Personal into Configuración técnica as tabs, keeping old URLs working.
Branch: dev. Delivery strategy: ask-on-risk. Test runner: `npm run typecheck -w @la-verdu/admin`, `npm test -w @la-verdu/admin`, `npm run build -w @la-verdu/admin`.

## Specs

S1. `vista branches - me gustaria que sea parte de la vista config ya que es algo que no se usa mucho.png` — Sucursales debe vivir dentro de Configuración técnica, no como entrada separada del menú.
S2. `vista staff - tambien podria ser parte de config ya que no se actualiza diariamente ni mensualmente en algunos casos.png` — Personal debe vivir dentro de Configuración técnica, no como entrada separada del menú.
S3. Interpretación del diseño: `/config?tab=branches` y `/config?tab=staff` abren esas ABM reutilizando los componentes existentes; `/branches` y `/staff` redirigen a esas pestañas. Sin tab o con un valor desconocido se muestra General.

## Tasks

T1 — S1-S3 — route: parent inline — status: done — helper `parseConfigTab` con tests RED/GREEN. Evidence: `configTabs.test.ts` 2/2.
T2 — S1-S3 — route: parent inline — status: done — ConfigPage con pestañas y montaje condicional de General/Branches/Staff. Evidence: admin 32/32 y build OK.
T3 — S1-S3 — route: parent inline — status: done — App redirects y menú sin Sucursales/Personal. Evidence: `/branches` y `/staff` redirigen con `replace`; Layout sin esas entradas.
T4 — S1-S3 — route: parent — status: done — Verificación y commit. Evidence: root typecheck/test/build OK, Biome 5 archivos, `git diff --check` OK; commit `c0678fd`.

## Log

L1: "Sigamos con eso"
L2: Archivos fuente: `vista branches - me gustaria que sea parte de la vista config ya que es algo que no se usa mucho.png`, `vista staff - tambien podria ser parte de config ya que no se actualiza diariamente ni mensualmente en algunos casos.png`.
L3: Feature cerrado. Las URLs antiguas siguen funcionando como redirects a `/config?tab=...`. No se publicó ni se creó PR.
