#!/usr/bin/env bash
# Reclaim disk from Docker on a small VPS.
#
# Reclaims:
#   - build cache above the retained floor (default 500 MB)
#   - dangling images (untagged layers left by rebuilds)
#
# Running containers and their images are never touched, so this is safe to
# run while the stack is serving. The daemon configuration installed by
# install-host-config.sh keeps the cache bounded automatically; this script
# cleans up what accumulated before that.
#
# Usage:
#   sudo ./scripts/docker-maintenance.sh
#   sudo ./scripts/docker-maintenance.sh --keep-storage 300MB
#   ./scripts/docker-maintenance.sh --dry-run
#
# Optional env:
#   KEEP_STORAGE  (default 500MB)

set -euo pipefail

KEEP_STORAGE="${KEEP_STORAGE:-500MB}"
DRY_RUN=false

log() { echo "[docker-maintenance] $*"; }
fail() { echo "[docker-maintenance] ERROR: $*" >&2; exit 1; }

usage() {
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "${BASH_SOURCE[0]}"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --keep-storage)
      [ -n "${2:-}" ] || fail "--keep-storage needs a value, e.g. 500MB"
      KEEP_STORAGE="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *) fail "unknown argument: $1" ;;
  esac
done

command -v docker >/dev/null 2>&1 || fail "docker is not installed"
docker info >/dev/null 2>&1 || fail "cannot talk to the docker daemon (run as root)"

log "disk usage before:"
docker system df 2>/dev/null | sed 's/^/  /'

log "df on / before:"
df -h / | tail -1 | sed 's/^/  /'

if [ "$DRY_RUN" = "true" ]; then
  log "dry run: would prune build cache keeping $KEEP_STORAGE and remove dangling images."
  exit 0
fi

log "pruning build cache (keeping $KEEP_STORAGE)..."
if docker buildx version >/dev/null 2>&1; then
  docker buildx prune --force --keep-storage "$KEEP_STORAGE"
else
  # Legacy builder: it ignores --keep-storage, so this drops the whole cache.
  log "buildx not installed; falling back to the legacy builder prune."
  docker builder prune --force
fi

log "pruning dangling images..."
docker image prune --force

log "disk usage after:"
docker system df 2>/dev/null | sed 's/^/  /'

log "df on / after:"
df -h / | tail -1 | sed 's/^/  /'

log "running containers (must be unchanged):"
docker ps --format '  {{.Names}}  {{.Status}}' || true
