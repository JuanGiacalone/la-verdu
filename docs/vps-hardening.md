# Hardening del VPS — La Verdu (producción)

Checklist y procedimiento para asegurar el VPS que corre La Verdu (perfil B / Coolify).

## 1. Checklist de hardening

### Acceso

- [ ] SSH solo con clave pública (`PasswordAuthentication no`).
- [ ] Root login deshabilitado (`PermitRootLogin no`).
- [ ] Usuario no-root para administración (`owl` en el VPS de staging) con sudo sin contraseña.
- [ ] Tailscale instalado y SSH restringido a la tailnet (ver `docs/tailscale-vps-access.md`).
- [ ] Fail2ban activo para SSH.

### Sistema

- [ ] Sistema operativo actualizado (`apt update && apt upgrade`).
- [ ] Actualizaciones automáticas de seguridad (unattended-upgrades).
- [ ] Zona horaria correcta (`timedatectl`).
- [ ] NTP sincronizado.

### Red

- [ ] Firewall UFW activo (ver `scripts/configure-firewall.sh`).
- [ ] 80/443 cerrados al público (el túnel de Cloudflare es saliente). Se abren solo con `ALLOW_PUBLIC_WEB=true`.
- [ ] SSH (22) solo por Tailscale (o cerrado al público).
- [ ] API (3000) solo por Tailscale (si se usa print-agent).
- [ ] PostgreSQL (5432) solo localhost.

### Aplicación

- [ ] `.env` con permisos 600, owner `laverdu`.
- [ ] `SESSION_SECRET` único y fuerte.
- [ ] `ADMIN_PASSWORD` cambiado del default.
- [ ] Secretos no commiteados.
- [ ] Backups cifrados y offsite configurados.
- [ ] Restore drill exitoso.

### Contenedores (Coolify/Dokploy)

- [ ] Volúmenes persistentes para DB y backups.
- [ ] Imágenes actualizadas.
- [ ] No exponer puertos innecesarios.
- [ ] Variables de entorno gestionadas por la plataforma.

### Monitoreo

- [ ] Health checks configurados (`/health/ready`).
- [ ] Alertas de backup (si no hay backup en 25 h).
- [ ] Logs centralizados (`journalctl`).

## 2. Procedimiento detallado

### 2.1 Actualizar el sistema

```bash
sudo apt update && sudo apt upgrade -y
sudo apt autoremove -y
```

### 2.2 Actualizaciones automáticas de seguridad

```bash
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades
```

Verificar `/etc/apt/apt.conf.d/50unattended-upgrades`:
```
Unattended-Upgrade::Allowed-Origins {
    "${distro_id}:${distro_codename}-security";
};
Unattended-Upgrade::Automatic-Reboot "false";
```

### 2.3 Hardening de SSH

Editar `/etc/ssh/sshd_config`:
```
PasswordAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
AuthenticationMethods publickey
MaxAuthTries 3
ClientAliveInterval 300
ClientAliveCountMax 2
```

```bash
sudo systemctl reload ssh
```

El servicio se llama `ssh` en Ubuntu, no `sshd`. Con `reload` alcanza: no hace falta cortar las sesiones abiertas.

### 2.4 Fail2ban

```bash
sudo apt install -y fail2ban
sudo systemctl enable fail2ban
sudo systemctl start fail2ban
```

Configurar `/etc/fail2ban/jail.local`:
```ini
[sshd]
enabled = true
port = ssh
filter = sshd
logpath = /var/log/auth.log
maxretry = 3
bantime = 3600
findtime = 600
```

```bash
sudo systemctl restart fail2ban
sudo fail2ban-client status sshd
```

### 2.5 Firewall (UFW)

Ver `scripts/configure-firewall.sh` y `docs/tailscale-vps-access.md`.

```bash
sudo EXPOSE_API_TAILSCALE=true /opt/la-verdu/scripts/configure-firewall.sh
```

### 2.6 Tailscale

Ver `docs/tailscale-vps-access.md` y `scripts/install-tailscale.sh`.

### 2.7 Permisos de archivos

```bash
sudo chmod 600 /opt/la-verdu/.env
sudo chown laverdu:laverdu /opt/la-verdu/.env
sudo chmod 600 /opt/print-agent/config.json 2>/dev/null || true
```

### 2.8 Hardening de kernel (sysctl)

Crear `/etc/sysctl.d/99-la-verdu.conf`:
```
# Network hardening
net.ipv4.conf.all.rp_filter = 1
net.ipv4.conf.default.rp_filter = 1
net.ipv4.tcp_syncookies = 1
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.default.accept_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv4.conf.default.send_redirects = 0
net.ipv6.conf.all.accept_redirects = 0
net.ipv6.conf.default.accept_redirects = 0

# Disable IP forwarding (not a router)
net.ipv4.ip_forward = 0
net.ipv6.conf.all.forwarding = 0
```

```bash
sudo sysctl --system
```

### 2.9 Deshabilitar servicios innecesarios

```bash
# Listar servicios activos
systemctl list-units --type=service --state=running

# Deshabilitar lo que no se use (ejemplo)
sudo systemctl disable --now bluetooth 2>/dev/null || true
sudo systemctl disable --now cups 2>/dev/null || true
```

### 2.10 Cifrado de disco (opcional, recomendado)

Para perfil A (en sitio) es obligatorio. Para VPS, depende del proveedor:
- Hetzner: habilitar "Encrypted Volumes".
- DigitalOcean: no soporta cifrado de disco completo; usar LUKS manualmente.
- AWS/GCP: usar volúmenes cifrados (EBS/CMEK).

### 2.11 Backups y recuperación

Ver `docs/backup-sop.md` y `docs/contingency-production-plan.md`.

### 2.12 Monitoreo y alertas

- Configurar alertas para:
  - `/health/ready` != 200.
  - Disco > 80%.
  - Backup no generado en 25 h.
  - Cola de impresión con FAILED/ABANDONED.
  - Conversaciones escaladas > umbral.

## 3. Scripts de hardening

Cuatro scripts cubren el host. Todos son idempotentes en el sentido de que se pueden volver a correr sin dejar el sistema en un estado distinto del que ya tenía; `install-access-hardening.sh` no reescribe nada ni recarga sshd cuando el estado ya está aplicado y los valores efectivos son correctos.

| Script                                | Qué aplica                                                                                   |
| ------------------------------------- | -------------------------------------------------------------------------------------------- |
| `scripts/harden-vps.sh`               | Actualizaciones del sistema, NTP, unattended-upgrades, fail2ban, sysctl                      |
| `scripts/install-access-hardening.sh` | Sudo sin contraseña para la cuenta de operación y drop-in de sshd (sin root, sin contraseña) |
| `scripts/install-host-config.sh`      | `/etc/docker/daemon.json`, límites de BuildKit y tope de journald                            |
| `scripts/configure-firewall.sh`       | UFW: 22 y 3000 solo por Tailscale, 80/443 cerrados, UDP 41641 para conexión directa          |

Guía de uso detallada de cada script, con verificación y rollback: [`docs/scripts-sop.md`](scripts-sop.md).

### 3.1 Orden de aplicación

```bash
# 1. Paquetes, fail2ban y sysctl. No cambia el acceso SSH.
sudo ./scripts/harden-vps.sh

# 2. Configuración de contenedores y logs (no corta el servicio: live-restore)
sudo ./scripts/install-host-config.sh

# 3. Firewall. Antes de habilitar UFW, dejar armado un rollback por si se
#    pierde el acceso:  nohup bash -c 'sleep 300; ufw --force disable' &
sudo EXPOSE_API_TAILSCALE=true ./scripts/configure-firewall.sh

# 4. Acceso. Instala primero el sudo sin contraseña, verifica que funciona y
#    recién entonces deshabilita el login de root.
sudo ./scripts/install-access-hardening.sh

# 5. Confirmar el cambio de acceso dentro de la ventana de rollback
sudo touch /var/lib/la-verdu/ssh-hardening-confirmed
```

El orden importa: el paso 4 deja el host sin login de root, así que los pasos anteriores tienen que estar verificados antes. `harden-vps.sh` va primero porque sólo instala paquetes y ajustes de kernel, sin tocar el método de acceso.

`install-access-hardening.sh` se niega a aplicar el drop-in de sshd si la cuenta de operación no tiene sudo sin contraseña: deshabilitar root sin una vía de elevación deja el host inaccesible. Verifica además los valores efectivos con `sshd -T`, porque un drop-in anterior en el orden de carga gana (sshd usa el primer valor que obtiene para cada directiva).

### 3.2 Firewall: puertos públicos

Por defecto el script **no** abre 80/443. La topología de producción publica HTTP por un túnel de Cloudflare saliente y el admin escucha en `127.0.0.1`, así que nada en el host escucha en 80/443. Se abren solo con `ALLOW_PUBLIC_WEB=true`, por ejemplo si se pone Caddy a terminar TLS en el propio VPS.

UFW permite UDP 41641 para que Tailscale use conexión directa; sin esa regla todo el tráfico cae al relay DERP y cada sesión SSH o de base de datos toma el camino lento.

## 4. Configuración aplicada (staging, `giacatec-01`)

Estado verificado del VPS de staging al momento de escribir esta guía:

| Componente          | Valor aplicado                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Docker              | `log-opts` 10 MB x 3, `live-restore` activo, GC de build con piso de 500 MB                                                                            |
| DNS de contenedores | `1.1.1.1`, `8.8.8.8` en el daemon. Los contenedores no alcanzan el MagicDNS de Tailscale (`100.100.100.100`), que sólo existe en `tailscale0` del host |
| BuildKit            | `max-parallelism = 1` (`/etc/docker/buildkitd.toml`) más `docker-buildx` instalado                                                                     |
| Journal             | `SystemMaxUse=200M`, `SystemMaxFileSize=50M`                                                                                                           |
| Swap                | 1,5 GB de swapfile (builds de `npm ci` + `tsc` en 1 vCPU / 1 GB)                                                                                       |
| UFW                 | 22 y 3000 solo por `tailscale0`; 3000 denegado en público; 80/443 cerrados; UDP 41641 abierto                                                          |
| SSH                 | `PermitRootLogin no`, `PasswordAuthentication no`, `MaxAuthTries 3`                                                                                    |
| Acceso              | `owl` por llave sobre Tailscale, con `sudo` sin contraseña                                                                                             |
| systemd             | Los contenedores **no** son unidades systemd: los supervisa Docker con `restart: unless-stopped`                                                       |

Notas operativas del host:

- `/opt/la-verdu` **no es un clon de git**: el despliegue copia archivos y deja la revisión en `.deployed-revision`.
- El override de staging (`/opt/la-verdu/stage.tailscale.yml`) vive solo en el VPS, no en el repositorio.
- Las imágenes se construyen en el propio VPS. Con `max-parallelism = 1` y 1,5 GB de swap el build no debería tumbar el stack, pero compite por CPU con la API.
- Estado 2026-12-09: los DNS públicos `1.1.1.1`/`8.8.8.8` dejaron de ser alcanzables desde el host. `daemon.json` usa `100.100.100.100`, `ipv6: true` y `fixed-cidr-v6: fd00:dead:beef::/64`; `prod.yml` define la red `app` con `172.20.0.0/16` y `fd00:beef::/64`. BuildKit sigue usando `docker build --network=host` porque el bridge por defecto no se recreó con IPv6; ver `docs/scripts-sop.md` §5.

## 5. Verificación

```bash
# SSH
# sshd usa el primer valor que obtiene: hay que mirar los efectivos, no el archivo
sudo sshd -T | grep -E '^(permitrootlogin|passwordauthentication|pubkeyauthentication)'
sudo systemctl status ssh

# Acceso como cuenta de operación
ssh owl@<host> 'sudo -n true && echo ok'

# Fail2ban
sudo fail2ban-client status

# UFW
sudo ufw status verbose

# Docker y journal
sudo docker info --format '{{.LoggingDriver}}'
sudo docker ps --format '{{.Names}} {{.Status}}'
sudo journalctl --disk-usage

# Unattended upgrades
sudo unattended-upgrade --dry-run

# Tailscale
tailscale status
tailscale ping <host>   # debe decir "direct", no via DERP
```

## 6. Checklist de mantenimiento periódico

- [ ] Semanal: revisar logs (`sudo journalctl -u docker --since "7 days ago"` o `docker compose logs`).
- [ ] Semanal: verificar backups y restore drill.
- [ ] Mensual: actualizar paquetes (`apt update && apt upgrade`).
- [ ] Mensual: revisar usuarios y claves SSH.
- [ ] Mensual o si el disco crece: `sudo ./scripts/docker-maintenance.sh` (reclama caché de build y capas huérfanas).
- [ ] Trimestral: rotar secretos.
- [ ] Trimestral: probar rollback de migración.

---

**Última actualización:** 2026-12-02
