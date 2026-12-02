#!/usr/bin/env bash
# Install the host-level configuration La Verdu expects on a production VPS.
#
# What it applies:
#   - infra/host/docker-daemon.json  -> /etc/docker/daemon.json
#       log rotation (10 MB x 3 per container), live-restore, build cache GC
#   - infra/host/buildkitd.toml -> /etc/docker/buildkitd.toml
#       single concurrent build step and a bounded build cache, so a build
#       cannot OOM a 1 vCPU / 1 GB host
#   - docker-buildx package (BuildKit is what those limits apply to)
#   - rsync: the release procedure mirrors the checkout onto the host with
#       `rsync --delete`, so a host without rsync cannot be released to
#   - infra/host/journald-la-verdu.conf -> /etc/systemd/journald.conf.d/
#       SystemMaxUse=200M
#
# The script is idempotent: files are only rewritten when their content
# differs, and a service is only reloaded when something actually changed.
# Every change is verified; the Docker step aborts before touching the daemon
# if the configuration does not validate.
#
# Usage:
#   sudo ./scripts/install-host-config.sh
#   sudo ./scripts/install-host-config.sh --docker-only
#   sudo ./scripts/install-host-config.sh --journald-only
#   sudo ./scripts/install-host-config.sh --dry-run
#
# Optional env:
#   HEALTH_URL   (default http://127.0.0.1:3000/health/ready)
#   SKIP_HEALTH  true/false (default false)

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DAEMON_SOURCE="$REPO_ROOT/infra/host/docker-daemon.json"
DAEMON_TARGET="/etc/docker/daemon.json"
BUILDKIT_SOURCE="$REPO_ROOT/infra/host/buildkitd.toml"
BUILDKIT_TARGET="/etc/docker/buildkitd.toml"
JOURNALD_SOURCE="$REPO_ROOT/infra/host/journald-la-verdu.conf"
JOURNALD_TARGET="/etc/systemd/journald.conf.d/99-la-verdu.conf"

HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/health/ready}"
SKIP_HEALTH="${SKIP_HEALTH:-false}"

APPLY_DOCKER=true
APPLY_JOURNALD=true
DRY_RUN=false

log() { echo "[host-config] $*"; }
fail() { echo "[host-config] ERROR: $*" >&2; exit 1; }
warn() { echo "[host-config] WARN: $*" >&2; }

usage() {
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "${BASH_SOURCE[0]}"
}

for arg in "$@"; do
  case "$arg" in
    --docker-only) APPLY_JOURNALD=false ;;
    --journald-only) APPLY_DOCKER=false ;;
    --dry-run) DRY_RUN=true ;;
    -h | --help)
      usage
      exit 0
      ;;
    *) fail "unknown argument: $arg" ;;
  esac
done

if [ "$DRY_RUN" = "false" ] && [ "$(id -u)" -ne 0 ]; then
  fail "this script must run as root (use sudo)"
fi

# install_file <source> <target> <mode>
# Returns 0 when the file changed, 1 when it was already up to date.
install_file() {
  local source="$1" target="$2" mode="$3"

  [ -f "$source" ] || fail "missing source file: $source"

  if [ -f "$target" ] && cmp -s "$source" "$target"; then
    log "$target already up to date."
    return 1
  fi

  if [ "$DRY_RUN" = "true" ]; then
    log "would install $source -> $target (mode $mode)"
    return 0
  fi

  local backup=""
  if [ -f "$target" ]; then
    backup="${target}.bak.$(date +%Y%m%d%H%M%S)"
    cp -a "$target" "$backup"
    log "backed up existing $target to $backup"
  fi

  install -d -m 0755 "$(dirname "$target")"
  install -m "$mode" "$source" "$target"
  log "installed $source -> $target (mode $mode)"
  return 0
}

wait_for_health() {
  [ "$SKIP_HEALTH" = "true" ] && return 0

  local attempt code="" saw_listener=false
  for attempt in $(seq 1 30); do
    code=$(curl -s -m 3 -o /dev/null -w '%{http_code}' "$HEALTH_URL" 2>/dev/null || true)
    case "$code" in
      000 | "") : ;;
      *)
        saw_listener=true
        case "$code" in
          2* | 3*)
            log "health check passed: $HEALTH_URL ($code)"
            return 0
            ;;
        esac
        ;;
    esac
    sleep 2
  done

  if [ "$saw_listener" = "false" ]; then
    log "no listener answered at $HEALTH_URL; the API may bind to a specific address (e.g. the Tailscale IP). Set HEALTH_URL to check it, or SKIP_HEALTH=true. Skipping."
    return 0
  fi

  warn "health check returned $code at $HEALTH_URL after 60s"
  return 1
}

# ---------- release prerequisite: rsync ----------
# docs/scripts-sop.md §5 releases by mirroring the checkout with `rsync
# --delete`, so rsync has to exist on this side too. 2026-12-02: this host did
# not have it, the release silently fell back to `tar` (which cannot delete),
# and the mismatch was only noticed while rewriting the procedure. Checking it
# here means a freshly provisioned host never discovers the gap mid-release.
if [ "$DRY_RUN" = "false" ] && ! command -v rsync >/dev/null 2>&1; then
  log "installing rsync (required by the release procedure)..."
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq rsync >/dev/null 2>&1 ||
    fail "could not install rsync; install it and re-run"
  command -v rsync >/dev/null 2>&1 || fail "rsync installed but not usable"
  log "rsync is available."
fi

# ---------- docker daemon ----------
if [ "$APPLY_DOCKER" = "true" ]; then
  log "configuring the Docker daemon..."

  if [ "$DRY_RUN" = "false" ] && ! docker buildx version >/dev/null 2>&1; then
    log "installing docker-buildx (BuildKit is required for the build limits)..."
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-buildx >/dev/null 2>&1 ||
      fail "could not install docker-buildx; install it and re-run"
    docker buildx version >/dev/null 2>&1 || fail "docker-buildx installed but not usable"
    log "docker-buildx is available."
  fi

  if [ "$DRY_RUN" = "false" ] && command -v dockerd >/dev/null 2>&1; then
    dockerd --validate --config-file="$DAEMON_SOURCE" >/dev/null 2>&1 ||
      fail "daemon configuration does not validate: $DAEMON_SOURCE"
    log "daemon configuration validated."
  fi

  CHANGED=false
  install_file "$DAEMON_SOURCE" "$DAEMON_TARGET" 0644 && CHANGED=true
  install_file "$BUILDKIT_SOURCE" "$BUILDKIT_TARGET" 0644 && CHANGED=true

  if [ "$CHANGED" = "true" ] && [ "$DRY_RUN" = "false" ]; then
    log "restarting docker (live-restore keeps running containers up)..."
    systemctl restart docker || fail "docker failed to restart"
    for _ in $(seq 1 30); do
      docker info >/dev/null 2>&1 && break
      sleep 1
    done
    docker info >/dev/null 2>&1 || fail "docker did not become ready after restart"
    log "docker is ready."
    wait_for_health || true
  fi

  if [ "$DRY_RUN" = "false" ] && command -v docker >/dev/null 2>&1; then
    log "running containers:"
    docker ps --format '  {{.Names}}  {{.Status}}' || true
  fi
fi

# ---------- journald ----------
if [ "$APPLY_JOURNALD" = "true" ]; then
  log "configuring the journal size cap..."

  CHANGED=false
  install_file "$JOURNALD_SOURCE" "$JOURNALD_TARGET" 0644 && CHANGED=true

  if [ "$CHANGED" = "true" ] && [ "$DRY_RUN" = "false" ]; then
    systemctl restart systemd-journald || fail "systemd-journald failed to restart"
    log "systemd-journald restarted."
  fi

  if [ "$DRY_RUN" = "false" ]; then
    log "journal disk usage after apply:"
    journalctl --disk-usage 2>&1 | sed 's/^/  /' || true
  fi
fi

log "done."
