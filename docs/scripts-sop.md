# SOP de scripts — La Verdu

Manual operativo de los 17 scripts de `scripts/`. Las rutas de ejecución son `/opt/la-verdu` en el VPS y `/opt/print-agent` en el equipo del comercio. Los valores entre `<...>` hay que reemplazarlos; no pegues secretos en historiales compartidos ni en tickets.

**Regla transversal:** leé Riesgos antes de ejecutar. Un `--dry-run` no existe salvo que esté documentado. Los backups y las pruebas de carga/restauración también pueden borrar datos.

## 1. Índice y mapa de decisión

| Quiero hacer X                                                 | Script Y                                             |
| -------------------------------------------------------------- | ---------------------------------------------------- |
| Provisionar una instancia y generar su `.env`                  | `scripts/bootstrap-instance.sh`                      |
| Crear la base principal y la de pruebas                        | `scripts/init-db.sh`                                 |
| Cargar variables en el shell actual                            | `scripts/setup-env.sh`                               |
| Configurar backup diario simple, sin cifrar                    | `scripts/backup.sh` (no recomendado para producción) |
| Configurar backup cifrado, retención y copia offsite           | `scripts/backup-secure.sh`                           |
| Verificar un backup mediante restore real                      | `scripts/verify-backup.sh`                           |
| Aplicar paquetes, NTP, fail2ban, sysctl y, opcionalmente, sshd | `scripts/harden-vps.sh`                              |
| Configurar UFW                                                 | `scripts/configure-firewall.sh`                      |
| Instalar Tailscale                                             | `scripts/install-tailscale.sh`                       |
| Endurecer sudo y el acceso SSH del operador                    | `scripts/install-access-hardening.sh`                |
| Probar la guarda de sudo sin tocar el host                     | `scripts/test-access-hardening.sh`                   |
| Configurar Docker, BuildKit y journald                         | `scripts/install-host-config.sh`                     |
| Reclamar disco de Docker                                       | `scripts/docker-maintenance.sh`                      |
| Instalar Caddy y Cloudflare Tunnel                             | `scripts/install-edge.sh`                            |
| Instalar el agente de impresión                                | `scripts/install-print-agent.sh`                     |
| Ejecutar prueba de carga destructiva en una DB descartable     | `scripts/load-test.ts`                               |
| Probar transcripción real con Gemini                           | `scripts/test-gemini-audio.mjs`                      |

## 2. Orden de ejecución para un VPS nuevo

Esta secuencia presupone Ubuntu/Debian, consola del proveedor disponible y una cuenta no-root con clave SSH. Node 22+, PostgreSQL 16+, Docker con Compose y los archivos de la app son prerequisitos: ningún script instala ese conjunto completo (`docs/deployment-production.md`).

1. **Copiá el release a `/opt/la-verdu`** y creá la cuenta de operación. No hace falta que sea un checkout git; `bootstrap-instance.sh` solo exige que el directorio exista. Instalá los prerequisitos antes de seguir.
2. **Instalá Tailscale:** `sudo /opt/la-verdu/scripts/install-tailscale.sh`. Autenticá la URL que imprime. Verificación obligatoria desde otra terminal: `tailscale status` y `ssh <OPERATOR_USER>@<TAILSCALE_IP>`.
3. **Aplicá hardening base sin tocar sshd:** `sudo /opt/la-verdu/scripts/harden-vps.sh --skip-ssh`. El upgrade de paquetes no tiene rollback automático; en un host ya estable usá también `--skip-upgrade` y decidí las actualizaciones aparte.
4. **Configurá Docker y journald:** `sudo /opt/la-verdu/scripts/install-host-config.sh`. Reinicia Docker si cambian archivos; verificá `docker ps` y `/health/ready` si ya había stack.
5. **Provisioná DB, `.env`, build, migraciones y seed:** ejecutá `bootstrap-instance.sh` con todos los secretos requeridos. No uses `SETUP_CRON=true` hasta haber importado la clave GPG y creado la DB `_verify`. Revisá `.env`: para Compose agregá por separado `DB_USER`, `DB_PASSWORD` y `DB_NAME`, porque bootstrap solo escribe esos valores dentro de `DATABASE_URL` y `prod.yml` los interpola.
6. **Levantá el stack:** `cd /opt/la-verdu && docker compose -f infra/compose/prod.yml up -d --build`. En staging agregá `-p la-verdu-stage -f stage.tailscale.yml` como se detalla en Redeploy.
7. **Verificá antes de exponer nada:** `docker compose -f infra/compose/prod.yml ps` y `curl -fsS http://127.0.0.1:3000/health/ready`. Esperado: contenedores `Up`/`healthy` y JSON con `"status":"ready"`.
8. **Configurá el edge solo si tu topología lo usa:** `install-edge.sh` requiere dominio y, para crear túnel, login interactivo de Cloudflare. En el VPS actual el túnel es saliente; no abras 80/443 por defecto.
9. **Configurá backups:** generá un backup con `backup-secure.sh`, hacé un restore con `verify-backup.sh` y recién después instalá cron con `SETUP_CRON=true` o `docs/backup-sop.md`. La verificación **borra los esquemas** de la DB `_verify`/`_test`, nunca uses producción.
10. **Instalá el print-agent en el equipo del comercio**, no necesariamente en el VPS. Comprobá el servicio y un ticket de prueba antes de cerrar la instalación.
11. **Cerrá el firewall al final.** Armá primero el dead-man switch de la sección de `configure-firewall.sh`; luego ejecutalo. Abrí una **nueva** sesión SSH por Tailscale y verificá `/health/ready`. Este paso puede cortar acceso.
12. **Endurecé el acceso último:** `sudo /opt/la-verdu/scripts/install-access-hardening.sh`. Desde una sesión nueva comprobá `sudo -n true`; solo entonces `sudo touch /var/lib/la-verdu/ssh-hardening-confirmed`. Si no confirmás, el timer quita el drop-in de sshd.
13. **Verificación final:** `sudo /opt/la-verdu/scripts/install-access-hardening.sh --check`, `sudo ufw status verbose`, `sudo fail2ban-client status sshd`, backup reciente y health 200. Conservá la consola del proveedor hasta terminar.

## 3. Procedimientos por script

### `scripts/backup-secure.sh`

_Fuente de toda la sección: `scripts/backup-secure.sh`._
#### Qué hace

Ejecuta `pg_dump | gzip`, genera SHA-256 y cifra con GPG a destinatario público o passphrase AES256. Puede copiar `.gpg` y `.sha256` con rclone/rsync y borra localmente archivos que superan la retención.
#### Cuándo usarlo y cuándo no

Usalo para producción y cron. No lo uses sin probar descifrado/restore ni como backup simple sin cifrar; para eso existe el legacy, aunque tampoco se recomienda exponer dumps en claro.
#### Requisitos

`bash`, `pg_dump`, `gzip`, `gpg`, `sha256sum`, `find`; escritura en `BACKUP_DIR`, red/Postgres y rclone o rsync según el offsite. No exige root si el usuario tiene esos accesos.
#### Uso

```bash
sudo env DATABASE_URL='postgres://<DB_USER>:<DB_PASSWORD>@127.0.0.1:5432/<DB_NAME>' GPG_RECIPIENT='backup@la-verdu' BACKUP_DIR='/var/backups/la-verdu' RETENTION_DAYS='30' OFFSITE_ENABLED='true' OFFSITE_TOOL='rclone' OFFSITE_TARGET='<remote>:la-verdu' SHRED_PLAINTEXT='true' /opt/la-verdu/scripts/backup-secure.sh
```
Sin flags. Variables: `DATABASE_URL` (default dev local), `GPG_RECIPIENT` o `BACKUP_PASSPHRASE` (una obligatoria), `BACKUP_DIR`, `RETENTION_DAYS=30`, `OFFSITE_ENABLED=false`, `OFFSITE_TARGET`, `OFFSITE_TOOL=rclone|rsync`, `SHRED_PLAINTEXT=true`.
#### Qué modifica

Crea `BACKUP_DIR`, `la-verdu_UTC.sql.gz.gpg` y `.sha256`; el `.sql.gz` temporal se elimina con `shred` o `rm`. Copia a `OFFSITE_TARGET` y elimina `.gpg`/`.sha256` con antigüedad mayor a retención. No crea cron.
#### Verificación

```bash
ls -lt /var/backups/la-verdu/la-verdu_*.gpg /var/backups/la-verdu/la-verdu_*.sha256 | head
```
Debe mostrar ambos archivos del mismo timestamp y log `offsite copy done` si aplica. La prueba concluyente es `verify-backup.sh`, esperado `OK: backup verified`.
#### Rollback

No aplica al volcado: no altera la DB origen. Los archivos nuevos pueden retirarse manualmente; lo borrado por retención y lo ya propagado offsite no se revierte con este script.
#### Riesgos y notas

La retención es destructiva y offsite falla si falta target/tool. El SHA-256 se calcula sobre el **plaintext gzip**, no sobre el `.gpg`; `sha256sum -c` contra el cifrado no es válido. `SHRED_PLAINTEXT=false` igualmente borra el plaintext: solo cambia el método. El default de `DATABASE_URL` contiene credenciales de desarrollo, no de producción.

### `scripts/backup.sh`

_Fuente: `scripts/backup.sh`._
#### Qué hace

Genera un dump gzip en claro con timestamp local y elimina dumps `la-verdu_*.sql.gz` más viejos que la retención. Es el mecanismo legacy reemplazado por el backup cifrado.
#### Cuándo usarlo y cuándo no

Solo para entornos descartables o compatibilidad. No para producción, datos personales ni offsite: no cifra ni copia fuera del host.
#### Requisitos

`bash`, `pg_dump`, `gzip`, `find`, acceso a Postgres y escritura en destino; root no es obligatorio.
#### Uso

```bash
DATABASE_URL='postgres://<DB_USER>:<DB_PASSWORD>@127.0.0.1:5432/<DB_NAME>' BACKUP_DIR='/var/backups/la-verdu' RETENTION_DAYS='30' /opt/la-verdu/scripts/backup.sh
```
Sin flags. Variables: `DATABASE_URL` (default dev local), `BACKUP_DIR=/var/backups/la-verdu`, `RETENTION_DAYS=30`.
#### Qué modifica

Crea el directorio y `la-verdu_YYYYMMDD_HHMMSS.sql.gz`; borra dumps antiguos con ese patrón. No toca DB, servicios ni cron.
#### Verificación

```bash
latest=$(ls -t /var/backups/la-verdu/la-verdu_*.sql.gz | head -1); gzip -t "$latest" && printf 'gzip íntegro: %s\n' "$latest"
```
Esperado: `gzip íntegro: ...`. El script puede terminar con error pese al archivo válido; ver la nota siguiente.
#### Rollback

No aplica a la DB, que queda intacta. Se puede borrar el dump creado; los dumps eliminados por retención no son recuperables desde este script.
#### Riesgos y notas

Retención destructiva y dump en claro. Hay una línea literal `EOF` al final: después de informar éxito intenta ejecutar el comando `EOF`, produce `EOF: command not found` y normalmente sale 127. Es una discrepancia del código, no una falla del dump; no se modificó el script.

### `scripts/bootstrap-instance.sh`

_Fuente: `scripts/bootstrap-instance.sh`._
#### Qué hace

Genera `.env` si corresponde, crea DB principal/test mediante `init-db.sh`, ejecuta `npm ci`, build, migraciones, seed del negocio/admin y, opcionalmente, instala cron de backup y verificación semanal.
#### Cuándo usarlo y cuándo no

Para provisión inicial de una instancia ya copiada. No para redeploy rutinario ni contra una DB con datos que no quieras migrar/seedear; no levanta Compose, Caddy ni un servicio systemd.
#### Requisitos

Node 22+, npm, PostgreSQL/`psql`, `sudo -u postgres` o ejecución como postgres, y permisos sobre `APP_DIR`. Root para cron y ownership; red para npm. `APP_DIR` debe existir.
#### Uso

```bash
sudo env BUSINESS_NAME='<NEGOCIO>' DB_NAME='<db_slug>' DB_USER='laverdu' DB_PASSWORD='<SECRETO>' ADMIN_USERNAME='admin' ADMIN_PASSWORD='<SECRETO>' APP_DIR='/opt/la-verdu' INSTALL_DEPS='true' BUILD='true' RUN_MIGRATIONS='true' RUN_SEED='true' SKIP_DB_CREATE='false' GENERATE_ENV='true' FORCE_ENV='false' SETUP_CRON='false' /opt/la-verdu/scripts/bootstrap-instance.sh
```
Sin flags. Además soporta `DB_HOST=127.0.0.1`, `DB_PORT=5432`, `APP_USER` (auto: laverdu, owl o actual), `BUSINESS_OWNER_NAME`, `BUSINESS_PHONE`, `BUSINESS_ADDRESS`, `PORT=3000`, `GPG_RECIPIENT=backup@la-verdu`, `BACKUP_DIR`, `OFFSITE_ENABLED=false`, `OFFSITE_TARGET`. Para `.env` acepta `TZ_APP`, `LOG_LEVEL`, `SESSION_SECRET`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_API_VERSION`, `CHAT_BASE_URL`, `CHAT_API_KEY`, `CHAT_MODEL`, `STT_BASE_URL`, `STT_API_KEY`, `STT_MODEL`.
#### Qué modifica

`$APP_DIR/.env` (600), `node_modules`, artefactos `dist`, esquemas/datos de `$DB_NAME`; `$DB_NAME` y `${DB_NAME}_test` vía init. Con cron: `/etc/cron.d/la-verdu-backup` (644), `/var/backups/la-verdu`, `/var/log/la-verdu-backup.log` cuando corre cron. No crea `la-verdu.service`.
#### Verificación

```bash
cd /opt/la-verdu && test -s .env && test -f apps/api/dist/src/db/migrate.js && sudo -u postgres psql -U postgres -d '<db_slug>' -tAc 'SELECT current_database();'
```
Esperado: `<db_slug>`. Luego levantar Compose y exigir health 200. Con cron, `sudo crontab -l` no alcanza: revisar `sudo cat /etc/cron.d/la-verdu-backup`.
#### Rollback

No hay rollback integral. Restaurá un `.env` previo y un backup de DB; los cambios de npm/build se reemplazan redeplegando. Cron se quita manualmente. Borrar DB/usuario es una decisión humana destructiva.
#### Riesgos y notas

`ADMIN_PASSWORD` figura como opcional en el encabezado, pero el código la exige: la validación manda. `FORCE_ENV=true` pisa `.env`; `SESSION_SECRET` default queda `CHANGE_ME_SESSION_SECRET`. Para Compose agregá `DB_USER`, `DB_PASSWORD` y `DB_NAME` por separado (`infra/compose/prod.yml`). El cron contiene `DATABASE_URL` con contraseña y queda modo 644: protegerlo es pendiente operativo. El mensaje final sugiere crear systemd, no significa que lo haya creado.

### `scripts/configure-firewall.sh`

_Fuente: `scripts/configure-firewall.sh`._
#### Qué hace

Instala UFW si falta, **resetea todas sus reglas**, define deny incoming/allow outgoing y habilita el firewall. SSH queda público solo si no detecta Tailscale o se fuerza; API y web dependen de variables; permite UDP directo de Tailscale.
#### Cuándo usarlo y cuándo no

Al final del aprovisionamiento, con Tailscale y una segunda sesión verificadas. No en un host con reglas UFW ajenas que debas conservar ni sin consola/dead-man switch.
#### Requisitos

Root, `ip`, apt/red si falta `ufw`; interfaz Tailscale activa para el perfil cerrado. No requiere Docker.
#### Uso

```bash
sudo env SSH_PORT='22' EXPOSE_API_TAILSCALE='true' ALLOW_PUBLIC_WEB='false' ALLOW_TAILSCALE_DIRECT='true' TAILSCALE_DIRECT_PORT='41641' TAILSCALE_IFACE='tailscale0' API_PORT='3000' /opt/la-verdu/scripts/configure-firewall.sh
```
Sin flags. Además `ALLOW_SSH_PUBLIC=true|false`; si no se define, auto-detecta Tailscale. Para abrir Caddy público: `ALLOW_PUBLIC_WEB=true`; para desactivar ruta directa: `ALLOW_TAILSCALE_DIRECT=false`.
#### Qué modifica

Paquete `ufw`, base completa de reglas UFW y estado habilitado. No edita sshd ni Tailscale; no crea archivos propios de aplicación.
#### Verificación

```bash
sudo ufw status verbose
```
Esperado: `Status: active`, 22/tcp y opcionalmente 3000 solo en `tailscale0`, 3000 deny, 41641/udp allow, 80/443 ausentes salvo apertura. Desde otra terminal: `ssh <OPERATOR_USER>@<TAILSCALE_IP> 'curl -fsS http://127.0.0.1:3000/health/ready'`.
#### Rollback

Antes de aplicar: `sudo bash -c 'nohup bash -c "sleep 240; ufw --force disable" >/var/log/la-verdu-ufw-rollback.log 2>&1 & echo $! >/run/la-verdu-ufw-rollback.pid'`. Tras probar una sesión nueva: `sudo kill "$(cat /run/la-verdu-ufw-rollback.pid)"`. Rollback manual inmediato desde consola: `sudo ufw --force disable`; las reglas previas al reset no se restauran.
#### Riesgos y notas

**Lockout y pérdida de reglas ajenas.** `ALLOW_SSH_PUBLIC=false` sin `tailscale0` puede dejar SSH inalcanzable. `ALLOW_SSH_PUBLIC=true` expone SSH a Internet. El script no tiene timer propio ni prueba posterior de health.

### `scripts/docker-maintenance.sh`

_Fuente: `scripts/docker-maintenance.sh`._
#### Qué hace

Muestra consumo, poda caché de build conservando un piso y elimina imágenes dangling; al final lista contenedores activos. No borra volúmenes ni imágenes usadas por contenedores.
#### Cuándo usarlo y cuándo no

Cuando Docker consume disco o después de builds. No como solución a volúmenes/DB grandes ni si necesitás conservar caché para builds offline.
#### Requisitos

Docker CLI/daemon accesible, root o grupo docker; buildx opcional. Red no necesaria.
#### Uso

```bash
sudo /opt/la-verdu/scripts/docker-maintenance.sh --keep-storage 500MB
/opt/la-verdu/scripts/docker-maintenance.sh --dry-run
/opt/la-verdu/scripts/docker-maintenance.sh --help
```
Flags: `--keep-storage <valor>`, `--dry-run`, `-h|--help`. Env: `KEEP_STORAGE=500MB`; el flag tiene precedencia.
#### Qué modifica

Caché BuildKit/legacy e imágenes sin tag. Dry-run solo consulta `docker system df`, `df` y anuncia acciones; no cambia archivos ni servicios.
#### Verificación

```bash
sudo docker system df && df -h / && sudo docker ps --format '{{.Names}} {{.Status}}'
```
Esperado: menor `Build cache`/`Images` o más espacio y los mismos contenedores `Up`.
#### Rollback

No aplica: caché e imágenes dangling no se restauran. Se reconstruyen desde fuentes/red; los contenedores no deberían cambiar.
#### Riesgos y notas

Sin buildx cae a `docker builder prune --force`, que ignora el piso y elimina toda la caché legacy. Es destructivo sobre caché; instalá buildx con `install-host-config.sh` antes si ese piso importa.

### `scripts/harden-vps.sh`

_Fuente: `scripts/harden-vps.sh`._
#### Qué hace

Actualiza paquetes, configura zona/NTP, unattended-upgrades, drop-in de fail2ban y sysctl, deshabilita bluetooth/cups/avahi y limpia apt. Salvo `--skip-ssh`, también edita directamente `sshd_config` y recarga SSH.
#### Cuándo usarlo y cuándo no

Para hardening general. En La Verdu preferí `--skip-ssh` y dejá sshd a `install-access-hardening.sh`; no corras upgrade completo durante una ventana sin mantenimiento.
#### Requisitos

Root, apt/Ubuntu/Debian, red, systemd, sshd si no se omite. No configura UFW ni Tailscale.
#### Uso

```bash
sudo /opt/la-verdu/scripts/harden-vps.sh --skip-upgrade --skip-ssh
sudo env SSH_PORT='22' TIMEZONE='America/Argentina/Buenos_Aires' INSTALL_FAIL2BAN='true' ENABLE_UNATTENDED='true' /opt/la-verdu/scripts/harden-vps.sh --skip-ssh --skip-services
```
Flags: `--skip-upgrade`, `--skip-ssh`, `--skip-services`, `--skip-fail2ban`, `-h|--help`. Env: `SSH_PORT=22`, `TIMEZONE`, `INSTALL_FAIL2BAN=true`, `ENABLE_UNATTENDED=true`. `SSH_PORT` se lee pero no tiene ningún efecto en el código; el jail fija `port = ssh`.
#### Qué modifica

Paquetes apt; `/etc/apt/apt.conf.d/20auto-upgrades` y `50unattended-upgrades`; `/etc/fail2ban/jail.local`; `/etc/sysctl.d/99-la-verdu.conf`; `/etc/ssh/sshd_config` y backup `.bak.YYYYMMDD` si aplica. Servicios: systemd-timesyncd, unattended-upgrades, fail2ban, ssh/sshd, bluetooth, cups, avahi-daemon.
#### Verificación

```bash
sudo sshd -t && sudo fail2ban-client status sshd && sudo sysctl net.ipv4.tcp_syncookies && timedatectl
```
Esperado: jail `sshd`, `Currently banned: 0` salvo incidentes, `net.ipv4.tcp_syncookies = 1`, zona y NTP correctos. Para los valores SSH efectivos: `sudo sshd -T | grep -E '^(permitrootlogin|passwordauthentication|pubkeyauthentication)'`.
#### Rollback

No automático. Restaurá backups de sshd y versiones previas de archivos, recargá el servicio correspondiente; paquetes removidos/actualizados y autoremove requieren intervención del proveedor del SO.
#### Riesgos y notas

Upgrade/autoremove pueden ser irreversibles en la práctica; sshd default puede cortar acceso y no tiene timer. Fail2ban excluye `127.0.0.1/8`, `::1`, `100.64.0.0/10` y `fd7a:115c:a1e0::/48`: no repitas el incidente de banear la tailnet. La recuperación por wildcard de backups sshd puede ser ambigua si hay varios del mismo día; conservá copia manual.

### `scripts/init-db.sh`

_Fuente: `scripts/init-db.sh`._
#### Qué hace

Como postgres, crea rol si falta y bases principal y `${DB_NAME}_test` si faltan, ambas con ese owner. Imprime la `DATABASE_URL` resultante, incluida la contraseña.
#### Cuándo usarlo y cuándo no

En provisión inicial o mediante bootstrap. No para rotar password de un rol existente, validar nombres no confiables ni crear solo una base sin la test.
#### Requisitos

PostgreSQL local, `psql`, permisos de superusuario (ideal `sudo -u postgres`). No necesita red externa ni root directo.
#### Uso

```bash
sudo -u postgres env DB_NAME='laverdu' DB_USER='laverdu' DB_PASSWORD='<SECRETO>' /opt/la-verdu/scripts/init-db.sh
```
Sin flags. Env: `DB_NAME=laverdu`, `DB_USER=laverdu`, `DB_PASSWORD=CONTRASEÑA_SEGURA`; `DB_TEST_NAME` se deriva y no es configurable.
#### Qué modifica

Rol y catálogos PostgreSQL; crea `DB_NAME` y `${DB_NAME}_test`. No escribe archivos del repo ni configura servicios.
#### Verificación

```bash
sudo -u postgres psql -U postgres -d laverdu -tAc 'SELECT current_database();' && sudo -u postgres psql -U postgres -d laverdu_test -tAc 'SELECT current_database();'
```
Esperado: `laverdu` y `laverdu_test`.
#### Rollback

No automático. Con decisión humana y backup: `DROP DATABASE` para ambas y luego `DROP ROLE` solo si no quedan dependencias. No lo ejecutes sobre producción para “deshacer” una prueba.
#### Riesgos y notas

Es idempotente para existencia, pero no actualiza contraseña ni owner existentes. Los valores se interpolan en SQL sin validación/escape local; bootstrap valida `DB_NAME`, no todos los demás. Cambiá el password default y evitá que la URL impresa quede en logs.

### `scripts/install-access-hardening.sh`

_Fuentes: `scripts/install-access-hardening.sh`, `infra/host/sshd-la-verdu.conf`, `infra/host/sudoers-operator-nopasswd`._
#### Qué hace

Instala sudo NOPASSWD general para el operador, prueba elevación real y recién entonces instala un drop-in sshd `00-` sin root/password. Valida sintaxis y valores efectivos y arma rollback antes de recargar.
#### Cuándo usarlo y cuándo no

Después de comprobar login por clave del operador y tener consola. No con una cuenta inexistente, sin `Include` de drop-ins ni con sudo restringido a comandos.
#### Requisitos

Root para aplicar; `--check` puede ser no-root. `sshd`, `visudo`, sudo, systemd, archivos fuente de `infra/host` y cuenta con clave ya funcional.
#### Uso

```bash
sudo env OPERATOR_USER='owl' ROLLBACK_SECONDS='600' /opt/la-verdu/scripts/install-access-hardening.sh
/opt/la-verdu/scripts/install-access-hardening.sh --check
sudo /opt/la-verdu/scripts/install-access-hardening.sh --sudo-only
sudo /opt/la-verdu/scripts/install-access-hardening.sh --sshd-only
```
Flags: `--check`, `--sudo-only`, `--sshd-only`, `-h|--help`. Env: `OPERATOR_USER=owl`, `ROLLBACK_SECONDS=600` (`0` lo deshabilita), `SUDO=sudo` (para stubs de test). Confirmación: `sudo touch /var/lib/la-verdu/ssh-hardening-confirmed`.
#### Qué modifica

`/etc/sudoers.d/90-la-verdu-operator-nopasswd` (0440), `/etc/ssh/sshd_config.d/00-la-verdu-hardening.conf`; elimina el legacy `99-la-verdu-hardening.conf`. Crea directorio/marca de confirmación y `/var/log/la-verdu-access-hardening.log` solo si revierte. Recarga `ssh` o `sshd`.
#### Verificación

```bash
ssh owl@<TAILSCALE_IP> 'sudo -n true && echo ok'
sudo sshd -T | grep -E '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication)'
```
Esperado: `ok`; `permitrootlogin no`, ambas autenticaciones por password/interactiva `no`, `pubkeyauthentication yes`. Después confirmá el timer antes de cerrar la sesión original.
#### Rollback

Automático solo para sshd: si no aparece la marca en `ROLLBACK_SECONDS`, borra el drop-in y recarga. Para revertir manualmente desde consola, quitá ese archivo y recargá `ssh`; el sudoers instalado permanece hasta retirarlo expresamente.
#### Riesgos y notas

Puede cortar root/password y dejar lockout si la nueva sesión no fue probada. `ROLLBACK_SECONDS=0` elimina la red de seguridad. Es idempotente: si todo ya está efectivo no escribe, recarga ni arma timer. `--sshd-only` igual exige sudo general ya funcional.

### `scripts/install-edge.sh`

_Fuente: `scripts/install-edge.sh`._
#### Qué hace

Instala Caddy y cloudflared, escribe proxy `DOMAIN -> UPSTREAM`, crea/reutiliza un túnel, configura ingress/DNS y habilita ambos servicios. La creación del túnel requiere certificado de login previo.
#### Cuándo usarlo y cuándo no

En provisión de edge con dominio y Cloudflare/Caddy deseados. No en el VPS ya configurado sin revisar Caddyfile/túnel: pisa configuración; tampoco hace falta si otra plataforma administra el túnel.
#### Requisitos

Root, apt, curl/wget/gpg, red saliente y navegador para `cloudflared tunnel login`; systemd. DOMAIN siempre obligatorio, incluso si se omiten componentes.
#### Uso

```bash
sudo env DOMAIN='<DOMINIO>' UPSTREAM='http://localhost:3000' TUNNEL_NAME='la-verdu' INSTALL_CADDY='true' INSTALL_CF='true' SETUP_CADDY='true' SETUP_TUNNEL='true' CADDY_PORT='80' /opt/la-verdu/scripts/install-edge.sh
```
Sin flags. Env adicional `TUNNEL_ID=<uuid>` para reutilizar y evitar creación. Booleans independientes: `INSTALL_CADDY`, `INSTALL_CF`, `SETUP_CADDY`, `SETUP_TUNNEL` (todos default true).
#### Qué modifica

Paquetes/repos apt; `/usr/share/keyrings/caddy-stable-archive-keyring.gpg`, `/etc/apt/sources.list.d/caddy-stable.list`, `/etc/caddy/Caddyfile`, `/etc/cloudflared/config.yml`; `/tmp/cloudflared.deb` transitorio. Credenciales en `/root/.cloudflared/` y unidades `caddy`, `cloudflared` vía instaladores.
#### Verificación

```bash
sudo systemctl is-active caddy cloudflared && sudo caddy validate --config /etc/caddy/Caddyfile && curl -I 'https://<DOMINIO>'
```
Esperado: `active` para ambos, configuración válida y respuesta HTTP del dominio. `sudo cloudflared tunnel info <TUNNEL_ID>` debe mostrar conectores activos.
#### Rollback

No automático. Restaurá Caddyfile/config.yml previos, `systemctl restart caddy cloudflared`; DNS/túnel y paquetes se retiran aparte. No borres credenciales si otros servicios usan ese túnel.
#### Riesgos y notas

Pisa archivos sin backup y reinicia servicios. Una validación Caddy fallida solo emite warning y aun así intenta reiniciar. Sin `/root/.cloudflared/cert.pem` ni `TUNNEL_ID`, deja pasos manuales y no garantiza túnel.

### `scripts/install-host-config.sh`

_Fuentes: `scripts/install-host-config.sh`, `infra/host/docker-daemon.json`, `infra/host/buildkitd.toml`, `infra/host/journald-la-verdu.conf`._
#### Qué hace

Valida e instala rotación Docker 10 MB x3, live-restore/GC 500 MB, BuildKit con un paso concurrente y journald limitado a 200 MB. Instala docker-buildx si falta y reinicia solo servicios cuyos archivos cambiaron. Instala `rsync` si falta: el procedimiento de release (§5) copia con `rsync --delete` y sin él el host se desvía del commit sin avisar.
#### Cuándo usarlo y cuándo no

En VPS Docker pequeños, antes de construir y ante logs/caché sin tope. No en Podman ni sin ventana para reiniciar Docker/journald; dry-run para inspección previa.
#### Requisitos

Root salvo dry-run, systemd, Docker/dockerd y apt si falta buildx o rsync, `curl` para health. Las fuentes deben estar bajo `infra/host` junto al release.
#### Uso

```bash
sudo /opt/la-verdu/scripts/install-host-config.sh
sudo /opt/la-verdu/scripts/install-host-config.sh --docker-only
sudo /opt/la-verdu/scripts/install-host-config.sh --journald-only
/opt/la-verdu/scripts/install-host-config.sh --dry-run
```
Flags: `--docker-only`, `--journald-only`, `--dry-run`, `-h|--help`. Env: `HEALTH_URL=http://127.0.0.1:3000/health/ready`, `SKIP_HEALTH=false`.
#### Qué modifica

`/etc/docker/daemon.json`, `/etc/docker/buildkitd.toml`, `/etc/systemd/journald.conf.d/99-la-verdu.conf`; backups `.bak.YYYYmmddHHMMSS` de targets previos. Paquetes docker-buildx y rsync; reinicia `docker` y/o `systemd-journald`. No crea ni amplía swap.
#### Verificación

```bash
sudo docker buildx version && rsync --version | head -1 && sudo docker info --format '{{.LoggingDriver}}' && sudo journalctl --disk-usage && docker ps --format '{{.Names}} {{.Status}}'
curl -fsS 'http://127.0.0.1:3000/health/ready'
```
Esperado: buildx válido, rsync presente, `json-file`, journal acotado tras limpieza, contenedores `Up` y health JSON ready.
#### Rollback

Copiá cada `.bak.<timestamp>` a su target original, reiniciá Docker/journald según corresponda. Si no había archivo previo, retirá el instalado tras conservar evidencia. No hay comando automático ni rollback del paquete.
#### Riesgos y notas

Reinicio de daemon, aunque live-restore busca preservar contenedores. Un health con HTTP de error solo warn y no aborta; sin listener también se omite: verificá vos. `SKIP_HEALTH=true` no valida la app. No promete resolver OOM si falta swap.

### `scripts/install-print-agent.sh`

_Fuente: `scripts/install-print-agent.sh`._
#### Qué hace

Crea usuario/directorio, instala o reutiliza el binario, escribe `config.json` con token y crea una unidad systemd con reinicio permanente. Puede construir backend WebSocket por Tailscale y agregar permisos USB.
#### Cuándo usarlo y cuándo no

En el Linux del comercio con impresora TCP/USB. No sin UUID/token emitidos por admin, sin binario o para actualizar antes de probar compatibilidad.
#### Requisitos

Root, systemd, `useradd`, binario print-agent compatible; red WSS/HTTPS o tailnet hacia API y TCP 9100 hacia impresora. Grupos lp/dialout para USB.
#### Uso

```bash
sudo env BACKEND_URL='wss://<DOMINIO>' BRANCH_ID='<UUID>' BRANCH_TOKEN='<SECRETO>' PRINTER_ADDRESS='tcp://192.168.1.100:9100' PRINTER_PORT='9100' BINARY_SOURCE='/tmp/print-agent' INSTALL_DIR='/opt/print-agent' CONFIG_PATH='/opt/print-agent/config.json' BINARY_PATH='/usr/local/bin/print-agent' SERVICE_NAME='print-agent' RUN_USER='printagent' ENABLE_SERVICE='true' START_SERVICE='true' /opt/la-verdu/scripts/install-print-agent.sh
```
Sin flags. Tailscale: `USE_TAILSCALE=true`, `TAILSCALE_IP=100.x.x.x`, `TAILSCALE_PORT=3000`, `TAILSCALE_TLS=false|true`; sobreescriben `BACKEND_URL` con `ws://`/`wss://`. Defaults: PRINTER_ADDRESS localhost:9100, rutas/servicio/usuario del ejemplo.
#### Qué modifica

Crea `RUN_USER`, `$INSTALL_DIR`, `$CONFIG_PATH` (600), `$BINARY_PATH` (0755), `/etc/systemd/system/${SERVICE_NAME}.service`; membresías lp/dialout en USB; daemon-reload, enable y restart de la unidad.
#### Verificación

```bash
sudo systemctl is-active print-agent && sudo journalctl -u print-agent -n 50 --no-pager
nc -zv 192.168.1.100 9100
```
Esperado: `active`, conexión a `/ws/print` sin errores de auth y `succeeded` en nc. En admin, `/admin/ops/status` debe tener `lastSeen` reciente y un ticket debe pasar a `PRINTED`.
#### Rollback

`sudo systemctl disable --now print-agent`; conservá config/binario para diagnóstico o retiralos manualmente junto con la unidad. El usuario y grupos no se revierten automáticamente. Rotá el token si quedó expuesto.
#### Riesgos y notas

Reinicia el agente y pisa config/unidad. `ENABLE_SERVICE=false` y `START_SERVICE=false` permiten preparar sin arrancar. El token queda en config; no lo imprimas. IP/puerto/UUID/token incorrectos impiden conexión o impresión.

### `scripts/install-tailscale.sh`

_Fuente: `scripts/install-tailscale.sh`._
#### Qué hace

Instala Tailscale con el instalador oficial si falta, ejecuta `tailscale up` con opciones y muestra peers. Opcionalmente intenta dejar TCP/22 solo en `tailscale0` mediante UFW.
#### Cuándo usarlo y cuándo no

Al inicio de provisión, con login interactivo disponible. No uses `DISABLE_PUBLIC_SSH=true` antes de probar una sesión por tailnet ni como reemplazo completo de `configure-firewall.sh`.
#### Requisitos

Root, curl/sh, red saliente, cuenta Tailscale y autenticación; UFW solo para cierre SSH.
#### Uso

```bash
sudo /opt/la-verdu/scripts/install-tailscale.sh
sudo env ENABLE_TAILSCALE_SSH='false' DISABLE_PUBLIC_SSH='false' ADVERTISE_ROUTES='10.0.0.0/24' /opt/la-verdu/scripts/install-tailscale.sh
```
Sin flags reales ni parser de argumentos. Env: `ENABLE_TAILSCALE_SSH=false` agrega `tailscale up --ssh`; `DISABLE_PUBLIC_SSH=false`; `ADVERTISE_ROUTES` vacío por default agrega `--advertise-routes=<CIDR>`.
#### Qué modifica

Paquete/servicio Tailscale y estado de identidad/rutas de la tailnet. Con cierre: borra regla UFW `22/tcp`, agrega 22 en tailscale0 y recarga UFW. No escribe archivos de la app.
#### Verificación

```bash
tailscale status && tailscale ip -4
```
Desde otra máquina: `tailscale ping <TAILSCALE_IP>` y `ssh <OPERATOR_USER>@<TAILSCALE_IP> 'echo ok'`; esperado respuesta directa/DERP y `ok` antes de cerrar puertos.
#### Rollback

`sudo tailscale down` desconecta el nodo. Para deshacer la regla, desde acceso alternativo: `sudo ufw delete allow in on tailscale0 to any port 22 proto tcp` y restaurá la política SSH anterior; no uses estas acciones desde tu única sesión remota.
#### Riesgos y notas

La ayuda anuncia `--ssh-only`, pero el código no parsea argumentos: pasarlo no cambia nada y no instala solo SSH. `DISABLE_PUBLIC_SSH=true` no garantiza cierre integral si existen otras reglas. Tailscale SSH es distinto de OpenSSH sobre tailnet; el VPS documentado usa este último.

### `scripts/load-test.ts`

_Fuente: `scripts/load-test.ts`._
#### Qué hace

Resetea la DB, migra y seedea, luego ejecuta flujos concurrentes de pedidos en CENTRO/NORTE con LLM/STT fixtures; informa latencias p50/p95/max, pedidos y print jobs.
#### Cuándo usarlo y cuándo no

Solo en una DB descartable para medir el handler sin servicios LLM reales. **Nunca en producción/staging compartido:** elimina los datos existentes antes de probar.
#### Requisitos

Node 22+, dependencias npm y `tsx`, PostgreSQL accesible con permiso de recrear esquema; no requiere `make dev-up` si ya existe una DB limpia.
#### Uso

```bash
TEST_DATABASE_URL='postgres://laverdu:<SECRETO>@127.0.0.1:5433/laverdu_test' npx tsx scripts/load-test.ts --per-branch=20
```
Flag único `--per-branch=<N>` (default 20, dos sucursales). Env: `TEST_DATABASE_URL` preferida, `DATABASE_URL` fallback; una es obligatoria. `TZ_APP=America/Argentina/Buenos_Aires` se lee aunque luego no se utiliza.
#### Qué modifica

Resetea esquema/datos de la URL, inserta seed, clientes, órdenes y print jobs. No modifica archivos ni servicios; no llama al LLM real porque usa fixture.
#### Verificación

La ejecución es su propia verificación. Con default esperá encabezado `40 flows`, `Success: 40/40 (100.0%)`, líneas CENTRO/NORTE y exit 0. Cualquier flujo fallido termina 1; revisá las primeras cinco causas impresas.
#### Rollback

No aplica: el reset inicial destruye los datos anteriores. Solo un backup externo permite recuperarlos; por eso la URL dedicada es requisito operativo, no una sugerencia.
#### Riesgos y notas

Altamente destructivo y carga Postgres. No hay `--help` implementado por el script. Un valor no numérico o semillas sin CENTRO/NORTE falla; no lo “arregles” apuntando a otra DB.

### `scripts/setup-env.sh`

_Fuente: `scripts/setup-env.sh`._
#### Qué hace

Exporta defaults y respeta valores ya presentes en el shell; no genera `.env`. La URL default apunta al host Docker `db`, no a localhost.
#### Cuándo usarlo y cuándo no

Con `source` para shells de desarrollo o comandos puntuales. No lo ejecutes como proceso si esperás conservar variables ni lo uses como sustituto de secretos de producción.
#### Requisitos

Bash; ningún paquete, root, red o servicio adicional para cargar valores.
#### Uso

```bash
source /opt/la-verdu/scripts/setup-env.sh
export DB_PASSWORD='<SECRETO>' ADMIN_PASSWORD='<SECRETO>' CHAT_API_KEY='<SECRETO>'
```
Sin flags. Exporta `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DATABASE_URL`, `TZ_APP`, `LOG_LEVEL`, `NODE_ENV`, `PORT`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_ROLE`, `CHAT_BASE_URL`, `CHAT_API_KEY`, `CHAT_MODEL`, `STT_BASE_URL`, `STT_API_KEY`, `STT_MODEL`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_API_VERSION`, `GPG_RECIPIENT`, `OFFSITE_ENABLED`, `OFFSITE_TARGET`.
#### Qué modifica

Solo el entorno del shell actual. No archivos, DB ni servicios; los valores posteriores sí pueden afectar comandos que los consuman.
#### Verificación

```bash
source scripts/setup-env.sh; printf 'DB_NAME=%s NODE_ENV=%s PORT=%s\n' "$DB_NAME" "$NODE_ENV" "$PORT"
```
Esperado final: `DB_NAME=laverdu NODE_ENV=production PORT=3000`; no imprimas secretos para verificar.
#### Rollback

No aplica a archivos. Para limpiar una variable: `unset DB_PASSWORD`; cerrar el shell descarta todo el entorno cargado.
#### Riesgos y notas

Hay un `EOF` literal al final: tras `La Verdu env loaded...` puede mostrar `EOF: command not found` y devolver 127 aunque las variables hayan quedado exportadas. Es un defecto conocido del archivo, no se corrigió en este documento.

### `scripts/test-access-hardening.sh`

_Fuente: `scripts/test-access-hardening.sh`._
#### Qué hace

Corre tres regresiones del chequeo de sudo usando un stub en un directorio temporal: acepta elevación general y rechaza reglas restringidas o con password. No aplica hardening.
#### Cuándo usarlo y cuándo no

Antes/después de cambiar `install-access-hardening.sh` o para validar su guarda. No prueba tu cuenta real, sshd, UFW ni una conexión remota.
#### Requisitos

Bash, `mktemp`, utilidades estándar y `sshd -T` para el `--check` subyacente; no root ni red. El target debe existir.
#### Uso

```bash
./scripts/test-access-hardening.sh
./scripts/test-access-hardening.sh /ruta/al/install-access-hardening.sh
```
Sin flags ni env de entrada propia. Un único argumento posicional opcional elige target. Internamente usa `SUDO`, `OPERATOR_USER`, `STUB_SUDO_ALLOW` y `STUB_SUDO_LIST` para el stub; no son opciones que debas configurar.
#### Qué modifica

Crea y elimina un `mktemp -d` con sudo simulado. No escribe sudoers/sshd ni cambia servicios; el target se invoca solo con `--check`.
#### Verificación

La salida final debe ser `PASS: 3/3` y exit 0; cualquier `FAIL` termina 1. Complemento real: `ssh owl@<TAILSCALE_IP> 'sudo -n true && echo ok'`.
#### Rollback

No aplica: sus cambios temporales se eliminan con trap y no toca configuración persistente.
#### Riesgos y notas

Bajo riesgo. Un PASS no autoriza a deshabilitar root: falta probar clave, sudo real, health y acceso alternativo en una sesión nueva.

### `scripts/test-gemini-audio.mjs`

_Fuente: `scripts/test-gemini-audio.mjs`._
#### Qué hace

Lee un audio, lo codifica base64 y lo envía a Gemini `generateContent` pidiendo solo transcripción en español. `.opus` usa MIME opus; cualquier otra extensión se trata como OGG.
#### Cuándo usarlo y cuándo no

Para validar key/modelo y transcripción con un audio de prueba autorizado. No con audio sensible sin consentimiento ni como prueba offline: envía contenido y credencial a Google.
#### Requisitos

Node con `fetch`, red HTTPS, `CHAT_API_KEY`, archivo legible y modelo con acceso. No root ni dependencias del repo.
#### Uso

```bash
CHAT_API_KEY='<SECRETO>' CHAT_MODEL='gemini-3.5-flash-lite' node scripts/test-gemini-audio.mjs /ruta/audio.ogg
```
Sin flags; exige un argumento de audio. Env: `CHAT_API_KEY` obligatoria y `CHAT_MODEL` con default indicado. No consume `CHAT_BASE_URL`: la URL de Google está fija en el archivo.
#### Qué modifica

No escribe archivos locales ni servicios. Produce una llamada externa con el audio y la key en query string; la respuesta puede quedar en logs del shell.
#### Verificación

Esperado `Transcript: <texto>` y exit 0. Sin key/audio sale 1 con mensaje; error HTTP imprime `Gemini error: <status>` y cuerpo, también exit 1.
#### Rollback

No aplica localmente porque no persiste cambios. No hay rollback del dato ya enviado al proveedor; aplican retención y controles de la cuenta externa.
#### Riesgos y notas

Costo/red/divulgación de audio y secreto. Validá extensión y MIME real; un WAV renombrado se anuncia como OGG. No ejecutes desatendido con audios de clientes.

### `scripts/verify-backup.sh`

_Fuente: `scripts/verify-backup.sh`._
#### Qué hace

Descifra un `.gpg` a temporal, elimina `drizzle` y `public` en la DB destino, recrea `public`, restaura el dump y muestra conteos de tablas. Exige que el nombre termine `_verify` o `_test`.
#### Cuándo usarlo y cuándo no

Para restore drill de un backup cifrado. Nunca contra producción ni una DB test con datos que quieras conservar; tampoco crea la DB destino.
#### Requisitos

`gpg`, `psql`, `gunzip`, `python3`, `mktemp`; DB ya creada y permisos de DROP/CREATE schema. Clave privada disponible o passphrase; red según URL.
#### Uso

```bash
sudo env VERIFY_DB_URL='postgres://laverdu:<SECRETO>@127.0.0.1:5432/laverdu_verify' GPG_RECIPIENT='backup@la-verdu' /opt/la-verdu/scripts/verify-backup.sh /var/backups/la-verdu/la-verdu_YYYYMMDD_HHMMSS.sql.gz.gpg
```
Sin flags; un argumento `.gpg` obligatorio. Env: `VERIFY_DB_URL` obligatoria y `GPG_RECIPIENT` o `BACKUP_PASSPHRASE`. Con passphrase simétrica omití recipient. El recipient selecciona la rama del código; GPG necesita la clave privada correspondiente.
#### Qué modifica

Destruye/recrea esquemas de la DB `_verify`/`_test` e inserta el dump. Crea y borra un directorio temporal con `restore.sql.gz`; no altera el archivo de backup ni servicios.
#### Verificación

La salida debe listar conteos para `customer`, `order`, `product`, `branch`, `staff`, `message` y terminar `OK: backup verified` con exit 0. `N/A` en una tabla indica consulta fallida, no una verificación completa.
#### Rollback

No aplica: los esquemas anteriores del destino ya fueron borrados. Recuperación solo desde otro backup; la guarda de sufijo es la barrera principal y no reemplaza revisar la URL.
#### Riesgos y notas

**Destructivo por diseño.** No valida el `.sha256` ni detecta `N/A` como fallo: revisá todos los conteos. La DB debe existir previamente, por ejemplo `${DB_NAME}_verify` creada manualmente; bootstrap solo crea `${DB_NAME}_test`, mientras su cron espera una `_verify`.

## 4. Troubleshooting

| Síntoma                                                    | Causa probable y diagnóstico                                                                                                                                                                                                                                                                                                                                                                                   | Corrección                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contenedores caídos                                        | `cd /opt/la-verdu && docker compose -p la-verdu-stage -f infra/compose/prod.yml -f stage.tailscale.yml ps -a`; reinicio Docker, build roto o DB unhealthy                                                                                                                                                                                                                                                      | `cd /opt/la-verdu && docker compose -p la-verdu-stage -f infra/compose/prod.yml -f stage.tailscale.yml logs --tail=100 api admin db`; corregir causa y `docker compose -p la-verdu-stage -f infra/compose/prod.yml -f stage.tailscale.yml up -d` (`infra/compose/prod.yml`).                                                                                                                    |
| `/health/ready` no da 200                                  | API caída, DB no healthy, migración pendiente o URL/puerto incorrecto                                                                                                                                                                                                                                                                                                                                          | `cd /opt/la-verdu && docker compose -p la-verdu-stage -f infra/compose/prod.yml -f stage.tailscale.yml ps`; `docker compose -p la-verdu-stage -f infra/compose/prod.yml -f stage.tailscale.yml logs --tail=100 api db`; ejecutar migración de Redeploy y luego `curl -fsS http://<TAILSCALE_IP>:3000/health/ready`. No uses `SKIP_HEALTH=true` como arreglo (`scripts/install-host-config.sh`). |
| Disco lleno por Docker                                     | Caché/capas dangling: `sudo docker system df && df -h /`                                                                                                                                                                                                                                                                                                                                                       | `sudo /opt/la-verdu/scripts/docker-maintenance.sh --dry-run`, luego con aprobación `sudo /opt/la-verdu/scripts/docker-maintenance.sh --keep-storage 500MB`. Sin buildx se pierde todo el caché legacy.                                                                                                                                                                                          |
| No aparecen logs con `journalctl -u la-verdu`              | Los contenedores no son unidades systemd (`docs/vps-hardening.md`)                                                                                                                                                                                                                                                                                                                                             | Usá `cd /opt/la-verdu && docker compose -p la-verdu-stage -f infra/compose/prod.yml -f stage.tailscale.yml logs -f --tail=100 api` o `sudo docker logs <contenedor>`; journald sí registra Docker, ssh, fail2ban y print-agent.                                                                                                                                                                 |
| Print-agent no conecta                                     | `systemctl`/`journalctl`: URL, branch/token, WebSocket, red o puerto 3000                                                                                                                                                                                                                                                                                                                                      | `sudo journalctl -u print-agent -n 100 --no-pager`; validar `/opt/print-agent/config.json`, `nc -zv <IP_IMPRESORA> 9100`, health API y regla Tailscale; reinstalar/reiniciar solo con valores correctos (`scripts/install-print-agent.sh`).                                                                                                                                                     |
| No puedo entrar por SSH                                    | Nueva sesión por tailnet y `tailscale ping`: UFW, drop-in sshd, clave/usuario o ban fail2ban                                                                                                                                                                                                                                                                                                                   | Desde consola: `sudo ufw status verbose`, `sudo sshd -T`, `sudo fail2ban-client status sshd`. El incidente documentado baneó la tailnet con `connection refused` y ping vivo; `sudo fail2ban-client set sshd unbanip 100.x.x.x` y mantené `ignoreip` tailnet de `scripts/harden-vps.sh`.                                                                                                        |
| BuildKit/buildx falla                                      | Falta buildx, daemon JSON inválido, caché/disco o configuración                                                                                                                                                                                                                                                                                                                                                | `sudo docker buildx version`; `sudo dockerd --validate --config-file=/etc/docker/daemon.json`; `sudo docker system df`; aplicar `sudo /opt/la-verdu/scripts/install-host-config.sh --docker-only` y revisar `cd /opt/la-verdu && docker compose -p la-verdu-stage -f infra/compose/prod.yml -f stage.tailscale.yml build api` (`scripts/install-host-config.sh`).                               |
| Build muere con `npm error Exit handler never called!`     | **No es memoria**: es DNS/red del build. El síntoma puede aparecer con `EAI_AGAIN` o como error genérico de npm después de ~80–140 s. En este host los DNS públicos ya no son alcanzables y MagicDNS devuelve solo IPv6, que el bridge no puede usar. | Seguí la sección “Build bloqueado: DNS público inalcanzable” en §5: backup de `daemon.json`, DNS MagicDNS temporal, `docker build --network=host`, restaurar daemon y recién después `up -d`. No reintentes `docker compose build` con la configuración actual. |
| Swap/RAM agotados durante build                            | VPS 1 GB, pasos concurrentes o caché; `free -h`, `swapon --show`, `dmesg` OOM                                                                                                                                                                                                                                                                                                                                  | BuildKit debe tener `max-parallelism = 1`; construí un servicio por vez y liberá caché. `install-host-config.sh` **no crea swap**. Ampliar/crear swap y editar fstab requiere decisión humana y espacio; verificá luego `free -h` y health.                                                                                                                                                     |
| Backup OK pero cron falla                                  | Defaults dev, GPG/offsite ausente, permisos o `EOF` legacy                                                                                                                                                                                                                                                                                                                                                     | Revisá `/var/log/la-verdu-backup.log`, ejecutá manualmente con las mismas env y hacé restore drill. No migres a `backup.sh` para evitar un problema de GPG.                                                                                                                                                                                                                                     |
| El dominio público devuelve error de Cloudflare (502/1033) | El origen del tunnel no alcanza el admin: `sudo journalctl -u cloudflared -n 50 --no-pager \| grep -i "unable to reach"`                                                                                                                                                                                                                                                                                       | El origen debe ser **`http://127.0.0.1:8080`** en el dashboard. `https://localhost:80` falla dos veces: nada escucha en el puerto 80 y el admin sirve HTTP plano, sin TLS. Ver 4.1.                                                                                                                                                                                                             |
| Un path público responde 200 sin pedir login               | El bypass de Cloudflare Access es por prefijo y sin distinguir mayúsculas; nginx sí distingue                                                                                                                                                                                                                                                                                                                  | Verificá con `curl -s -o /dev/null -w '%{http_code}' https://<dominio>/WEBHOOKS/WHATSAPP`: debe dar 404. La guarda vive en `apps/admin/nginx.conf`. Ver 4.1.                                                                                                                                                                                                                                    |

### 4.1 Exposición pública: tunnel y Access

Sólo hay una superficie pública y es el hostname del tunnel. Los hechos del despliegue actual:

| Elemento              | Valor                                                                     |
| --------------------- | ------------------------------------------------------------------------- |
| Origen del tunnel     | `http://127.0.0.1:8080` (el admin publicado por `infra/compose/prod.yml`) |
| Protección            | Cloudflare Access sobre el hostname completo                              |
| Único bypass admitido | path exacto `/webhooks/whatsapp` (webhook de Meta)                        |
| Otro listener         | ninguno: no hay nada en los puertos 80 ni 443 del host                    |

El admin (`apps/admin/nginx.conf`) es el único origen y enruta todo: `/` sirve la SPA, y `/api/`, `/admin/`, `/health/`, `/webhooks/`, `/metrics` y `/ws/` van a `api:3000` por la red de compose. Por eso **Access protege el hostname, no los paths**: cualquier regla de ingress mal ordenada o cualquier hostname que apunte al mismo origen hereda toda la superficie.

**Trampa de orden en el ingress.** cloudflared evalúa las reglas de arriba hacia abajo y gana la primera coincidencia. Una regla con `path` colocada _después_ de la regla del hostname completo nunca se aplica. Si el webhook debe ir directo a la API (`http://<TAILSCALE_IP>:3000`), la regla con `path` va primero; si no, borrala: el webhook ya funciona por nginx y la regla muerta sólo confunde.

**Trampa de mayúsculas en el bypass.** Cloudflare compara el path del bypass sin distinguir mayúsculas; nginx distingue. Sin guarda, `/WEBHOOKS/WHATSAPP` no coincide con `location /webhooks/` y cae al fallback de la SPA: 200 con `index.html`, sin login. `apps/admin/nginx.conf` resuelve eso con coincidencia exacta para el webhook y un `return 404` por regex para todo lo que se le parezca.

Verificación completa:

```bash
H=https://<dominio>
# todo esto debe dar 302 hacia el login de Access
for p in / /admin/ /admin/ops/status /metrics /api/branches; do
  printf '%-24s ' "$p"; curl -s -o /dev/null -m 10 -w '%{http_code} %{redirect_url}\n' "$H$p" | cut -c1-60
done
# el webhook debe llegar a la aplicación, no a Access
curl -s -m 10 -X POST -H 'Content-Type: application/json' -d '{}' \
  "$H/webhooks/whatsapp" -w ' <- %{http_code}\n'   # espera 403 {"error":"Invalid signature"}
# y ninguna variante debe responder 200
for p in /WEBHOOKS/WHATSAPP /webhooks/whatsapp/extra /webhooks/WhatsApp; do
  printf '%-28s ' "$p"; curl -s --path-as-is -o /dev/null -m 10 -w '%{http_code}\n' "$H$p"
done
```

Antes de cambiar el origen o el bypass, recordá que `/admin/ops/status` responde sin sesión: la única autenticación de esa superficie es Access. Si algún día se retira Access, hay que agregar sesión en la API.

## 5. Redeploy y actualización del VPS actual

Hechos del host: `/opt/la-verdu` **no es git**, el release copia archivos y registra `.deployed-revision`; `/opt/la-verdu/stage.tailscale.yml` existe solo en el host; compose activo `la-verdu-stage` y no hay `la-verdu.service` (`odd/tasks/vps-hardening.md`, `docs/vps-hardening.md`). No ejecutes `git pull`, `git checkout` ni reemplaces ese overlay.

1. **Prepará:** backup cifrado verificado, revisión anterior/anotada, espacio (`df -h /`, `sudo docker system df`) y health previo. Conseguí aprobación para build/restart/migraciones.
2. **Copiá desde un checkout limpio del revision**, preservando secretos y overlay. Nunca sincronices un working tree con archivos sin commitear: si los hay, generá un árbol temporal con `git archive`.
```bash
REVISION=$(git rev-parse HEAD)
SRC=$(mktemp -d)
git archive "$REVISION" | tar -x -C "$SRC"
ssh owl@<TAILSCALE_HOST> 'mkdir -p /tmp/la-verdu-release'
rsync -az --delete --exclude=.git --exclude=node_modules --exclude=.env --exclude=stage.tailscale.yml --exclude=.deployed-revision --exclude=.atl --exclude=stage.env.template --exclude=/setup-env.sh "$SRC/" owl@<TAILSCALE_HOST>:/tmp/la-verdu-release/
ssh owl@<TAILSCALE_HOST> 'sudo rsync -az --delete --exclude=.env --exclude=stage.tailscale.yml --exclude=.deployed-revision --exclude=.atl --exclude=stage.env.template --exclude=/setup-env.sh --exclude=node_modules --exclude=apps/print-agent/print-agent --exclude=.dev/ /tmp/la-verdu-release/ /opt/la-verdu/'
```
`--delete` es destructivo: no agregues rutas ni quites excludes sin revisión humana. **Antes del primer release con un conjunto de excludes nuevo, corré la segunda línea con `--dry-run --itemize-changes` agregado y mirá las líneas `*deleting`**: eso lista exactamente qué va a borrar `/opt/la-verdu`.

**`rsync` tiene que existir en los dos lados** (tu máquina y el host). El host lo instala `scripts/install-host-config.sh` de forma idempotente, junto con `docker-buildx`; si falta, el release no tiene forma de borrar archivos y el host se desvía del commit en silencio. `/opt/la-verdu` mezcla el release espejado con estado que es sólo del host, y por eso cada uno necesita su exclude:

| Ruta                  | Qué es                                                                                  |
| --------------------- | --------------------------------------------------------------------------------------- |
| `.env`                | secretos de producción/stage                                                            |
| `stage.tailscale.yml` | overlay de compose que existe sólo en el host                                           |
| `.deployed-revision`  | revisión registrada por el release                                                      |
| `.atl`                | registro local de skills del agente                                                     |
| `stage.env.template`  | plantilla de variables de stage armada a mano en el host                                |
| `/setup-env.sh`       | copia vieja del script (hoy vive en `scripts/setup-env.sh`); puede tener valores reales |
| `apps/print-agent/print-agent` | binario armado en el host, no versionado; conservar en el segundo salto         |
| `.dev/`               | salidas locales de simuladores/impresión; conservar en el segundo salto                 |
3. **Build y recreate en el host.** Usá siempre este conjunto exacto, el nombre de proyecto explícito y la IP de Tailscale en la misma línea que `sudo`:
```bash
BASE="--project-directory /opt/la-verdu/infra/compose --env-file /opt/la-verdu/.env \
 -f /opt/la-verdu/infra/compose/prod.yml \
 -f /opt/la-verdu/infra/compose/prod.tailscale.yml \
 -f /opt/la-verdu/stage.tailscale.yml"

sudo TAILSCALE_BIND_IP=<IP_DE_TAILSCALE_DEL_VPS> docker compose -p la-verdu-stage $BASE build admin
sudo TAILSCALE_BIND_IP=<IP_DE_TAILSCALE_DEL_VPS> docker compose -p la-verdu-stage $BASE up -d --no-deps admin
```

Tres trampas que ya costaron un incidente cada una:

- **`prod.yml` declara `name: la-verdu-prod`.** Sin `-p la-verdu-stage`, compose crea un stack paralelo: levanta su propia red, crea un volumen `la-verdu-prod_db-data` vacío y el admin choca con `Bind for 127.0.0.1:8080 failed: port is already allocated`. El stack real nunca se toca, pero queda basura para limpiar con `docker compose -p la-verdu-prod <mismos -f> down --remove-orphans` y borrando el volumen sobrante por nombre exacto.
- **`TAILSCALE_BIND_IP` no está en `.env`.** `prod.tailscale.yml` mapea `"${TAILSCALE_BIND_IP:-127.0.0.1}:3000:3000"`: si no la pasás, la API queda publicada en `127.0.0.1:3000` en vez de la IP de Tailscale. La aplicación sigue respondiendo por el túnel (nginx va por la red de compose), así que el error pasa desapercibido, pero se rompen el print-agent y cualquier regla de ingress que apunte directo a `http://<IP_TAILSCALE>:3000`. Verificá con `docker port la-verdu-stage-api-1` que diga la IP de Tailscale. **`export` + `sudo -E` no alcanza en este host**: sudo descarta la variable igual, así que va en la misma línea que `sudo`, como en el bloque de arriba.
- **Omitir `prod.tailscale.yml`** pierde el bind del puerto 3000 a la IP de Tailscale al recrear la API. Incluí siempre los tres archivos.
- **`.env` con texto en la primera línea:** Compose 2.40 falla con `key cannot contain a space`. Verificá con `awk 'NR==1 {print ($0 ~ /^[[:space:]]*#/ ? "ok" : "fix needed")}' /opt/la-verdu/.env`. Si dice `fix needed`, hacé backup y anteponé `#` **solo** a esa línea; no toques los secretos.

Para un cambio que sólo afecta una imagen (por ejemplo `nginx.conf` del admin), construí y recreá **sólo ese servicio** con `--no-deps`: api y db siguen con su uptime y el admin queda arriba en segundos.

Al verificar desde el host, tené en cuenta que `curl` sale con código 7 mientras el contenedor recién recreado todavía no escucha: en un script con `set -e` eso corta el bucle de espera antes de tiempo. Usá `code=$(curl ... || echo 000)` dentro del bucle.

4. **Migrá solo después de backup:** `sudo docker compose -p la-verdu-stage $BASE exec -T api node apps/api/dist/src/db/migrate.js`. No seedees ni corras `load-test.ts`.
5. **Verificá:** `sudo docker compose -p la-verdu-stage $BASE ps`, `curl -fsS http://<TAILSCALE_IP>:3000/health/ready` y el admin/dominio. Esperado: api/admin/db Up, DB healthy y JSON ready. Para confirmar que `/opt/la-verdu` coincide con el commit, compará hashes: `git show "$REVISION:$path" | sha256sum` en local contra `sha256sum /opt/la-verdu/$path` en el host, para cada archivo clave. Si el cambio fue de `apps/admin/nginx.conf`, verificá también `sudo docker exec la-verdu-stage-admin-1 grep -c "location = /webhooks/whatsapp" /etc/nginx/conf.d/default.conf`. Recién entonces registrá el release desde el checkout local: `printf '%s\n' "$REVISION" | ssh owl@<TAILSCALE_HOST> 'sudo tee /opt/la-verdu/.deployed-revision >/dev/null'`.

### Build bloqueado: DNS público inalcanzable (2026-12-09)

Síntoma: `npm error Exit handler never called!` durante `npm ci` del build de `admin` o `api`, ~80–140 s después de arrancar.

Diagnóstico rápido:

```bash
sudo docker run --rm alpine getent hosts registry.npmjs.org
sudo docker run --rm --network=host --dns 100.100.100.100 alpine wget -q -O /dev/null https://registry.npmjs.org/ && echo OK
```

Si el primer comando no devuelve nada y el segundo imprime `OK`, los DNS públicos (`1.1.1.1`, `8.8.8.8`) están bloqueados desde el host. MagicDNS (`100.100.100.100`) responde solo registros AAAA y el bridge de Docker no tiene ruta IPv6: por eso `docker compose build` sigue fallando aunque el DNS del daemon apunte a MagicDNS. Este CLI tampoco acepta `docker build --dns`.

Procedimiento autorizado (cambia configuración del daemon, requiere aprobación humana):

1. Hacé backup de `/etc/docker/daemon.json`.
2. Seteá `"dns": ["100.100.100.100"]` y reiniciá Docker (`live-restore` mantiene los contenedores arriba).
3. Construí cada imagen con build host-network: `sudo docker build --network=host -f apps/admin/Dockerfile -t la-verdu-stage-admin .` y `sudo docker build --network=host -f Dockerfile.api -t la-verdu-stage-api .` desde `/opt/la-verdu`.
4. Restaurá `daemon.json` y reiniciá/recargá Docker.
5. Recién entonces `docker compose -p la-verdu-stage ... up -d --no-deps admin api` y verificá health.

6. **Rollback:** si falla antes de migrar, recopiá el release anterior completo con los mismos excludes y repetí up `--build`. Si ya migró, el código anterior puede ser incompatible: restauración de DB solo con decisión humana y backup comprobado. No uses el rollback git de guías genéricas.

## 6. Reglas de seguridad para agentes

1. **Sin supervisión:** lecturas (`git status`, `docker ps`, logs sin secretos), `bash -n`, `--help`, `install-access-hardening.sh --check`, `install-host-config.sh --dry-run`, `docker-maintenance.sh --dry-run` y `test-access-hardening.sh`. Un dry-run no autoriza el comando real siguiente.
2. **Decisión humana obligatoria:** cualquier escritura fuera del repo, apt/upgrade, reinicio, firewall, cambios sshd/sudo/fail2ban, prune real, backup con retención, restore, migración/seed, redeploy, instalación edge/Tailscale/print-agent y envío de audio a Gemini.
3. **Prohibido sin DB descartable explícita:** `load-test.ts` y `verify-backup.sh`; ambos destruyen datos del destino. Confirmá URL y sufijo antes de pedir aprobación.
4. **Pueden bloquear al operador:** `configure-firewall.sh`, `install-access-hardening.sh`, `harden-vps.sh` sin `--skip-ssh`, `install-tailscale.sh` con `DISABLE_PUBLIC_SSH=true` y cambios/restarts de fail2ban. Mantené consola y sesión original abiertas; probá siempre una sesión nueva.
5. **Timer de acceso:** antes de recargar, el instalador ejecuta en segundo plano `sleep $ROLLBACK_SECONDS`; si no existe `/var/lib/la-verdu/ssh-hardening-confirmed`, borra `/etc/ssh/sshd_config.d/00-la-verdu-hardening.conf` y recarga `ssh`. Confirmá únicamente después de `ssh owl@<TAILSCALE_IP> 'sudo -n true && echo ok'` con `sudo touch /var/lib/la-verdu/ssh-hardening-confirmed` (`scripts/install-access-hardening.sh`).
6. **Firewall tiene timer aparte:** usá el patrón UFW documentado arriba y cancelalo solo tras verificar. El timer de acceso no revierte sudoers ni UFW; ninguno reemplaza consola del proveedor.
7. **Secretos y datos:** no imprimas `.env`, tokens, DATABASE_URL completas ni configs. No envíes dumps/audio a terceros sin autorización. No ejecutes comandos “para ver qué hace”: el código y este SOP son la evidencia previa.
