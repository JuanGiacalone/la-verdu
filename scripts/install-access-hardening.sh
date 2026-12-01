#!/usr/bin/env bash
# Harden operator access for La Verdu: passwordless sudo for the operator
# account, then sshd settings that remove root and password login.
#
# The two steps are coupled on purpose. Disabling root login without a working
# elevation path locks you out, so this script refuses to install the sshd
# drop-in until it can prove the operator account has passwordless sudo.
#
# Safety:
#   - `sshd -t` validates before any reload; a failed validation restores the
#     previous state.
#   - A rollback timer removes the drop-in and reloads sshd unless the change
#     is confirmed, so a bad result cannot strand you.
#
# Usage:
#   sudo ./scripts/install-access-hardening.sh              # sudo + sshd
#   sudo ./scripts/install-access-hardening.sh --check      # report only
#   sudo ./scripts/install-access-hardening.sh --sudo-only
#   sudo ./scripts/install-access-hardening.sh --sshd-only
#
# Optional env:
#   OPERATOR_USER       (default owl)
#   ROLLBACK_SECONDS    (default 600, 0 disables the timer)
#
# After applying, open a NEW session as the operator account and run `sudo -n
# true`. Then confirm:
#   sudo touch /var/lib/la-verdu/ssh-hardening-confirmed

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SSHD_SOURCE="$REPO_ROOT/infra/host/sshd-la-verdu.conf"
# The 00- prefix is load-bearing: sshd uses the FIRST value it obtains for each
# keyword, and cloud images ship 50-cloud-init.conf setting
# `PasswordAuthentication yes`. A 99- prefix loses to it.
SSHD_TARGET="/etc/ssh/sshd_config.d/00-la-verdu-hardening.conf"
LEGACY_SSHD_TARGET="/etc/ssh/sshd_config.d/99-la-verdu-hardening.conf"
SUDOERS_SOURCE="$REPO_ROOT/infra/host/sudoers-owl-nopasswd"
SUDOERS_TARGET="/etc/sudoers.d/90-la-verdu-operator-nopasswd"
CONFIRM_FILE="/var/lib/la-verdu/ssh-hardening-confirmed"

OPERATOR_USER="${OPERATOR_USER:-owl}"
ROLLBACK_SECONDS="${ROLLBACK_SECONDS:-600}"

CHECK_ONLY=false
APPLY_SUDO=true
APPLY_SSHD=true

log() { echo "[access-hardening] $*"; }
fail() { echo "[access-hardening] ERROR: $*" >&2; exit 1; }
warn() { echo "[access-hardening] WARN: $*" >&2; }

for arg in "$@"; do
  case "$arg" in
    --check) CHECK_ONLY=true ;;
    --sudo-only) APPLY_SSHD=false ;;
    --sshd-only) APPLY_SUDO=false ;;
    -h | --help)
      sed -n '2,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) fail "unknown argument: $arg" ;;
  esac
done

[ "$CHECK_ONLY" = "true" ] || [ "$(id -u)" -eq 0 ] || fail "this script must run as root (use sudo)"

id "$OPERATOR_USER" >/dev/null 2>&1 || fail "operator account does not exist: $OPERATOR_USER"

has_nopasswd_sudo() {
  sudo -l -U "$OPERATOR_USER" 2>/dev/null | grep -q 'NOPASSWD'
}

# ---------- report ----------
log "operator account: $OPERATOR_USER"
if has_nopasswd_sudo; then
  log "passwordless sudo: yes"
else
  log "passwordless sudo: no"
fi

if [ "$CHECK_ONLY" = "true" ]; then
  if [ -f "$SSHD_TARGET" ]; then
    log "sshd drop-in installed: $SSHD_TARGET"
  else
    log "sshd drop-in not installed"
  fi
  grep -Eq '^Include[[:space:]]+/etc/ssh/sshd_config\.d/\*\.conf' /etc/ssh/sshd_config ||
    warn "/etc/ssh/sshd_config does not include /etc/ssh/sshd_config.d/*.conf; the drop-in would be ignored"
  exit 0
fi

# ---------- passwordless sudo ----------
if [ "$APPLY_SUDO" = "true" ]; then
  log "installing passwordless sudo for $OPERATOR_USER..."
  if [ -f "$SUDOERS_TARGET" ] && cmp -s "$SUDOERS_SOURCE" "$SUDOERS_TARGET"; then
    log "$SUDOERS_TARGET already up to date."
  else
    install -m 0440 "$SUDOERS_SOURCE" "$SUDOERS_TARGET"
    visudo -c >/dev/null || {
      rm -f "$SUDOERS_TARGET"
      fail "sudoers validation failed; drop-in removed"
    }
    log "installed $SUDOERS_TARGET and validated it with visudo."
  fi
fi

has_nopasswd_sudo || fail "$OPERATOR_USER still has no passwordless sudo; refusing to disable root login"

# ---------- sshd ----------
if [ "$APPLY_SSHD" = "true" ]; then
  grep -Eq '^Include[[:space:]]+/etc/ssh/sshd_config\.d/\*\.conf' /etc/ssh/sshd_config ||
    fail "/etc/ssh/sshd_config does not include sshd_config.d; add the Include and re-run"

  log "installing the sshd drop-in..."
  # Drop a pre-rename copy that sorted too late to take effect.
  if [ -f "$LEGACY_SSHD_TARGET" ]; then
    rm -f "$LEGACY_SSHD_TARGET"
    log "removed superseded $LEGACY_SSHD_TARGET"
  fi

  PREVIOUS=""
  if [ -f "$SSHD_TARGET" ] && cmp -s "$SSHD_SOURCE" "$SSHD_TARGET"; then
    log "$SSHD_TARGET already up to date."
  else
    if [ -f "$SSHD_TARGET" ]; then
      PREVIOUS="$(mktemp)"
      cp -a "$SSHD_TARGET" "$PREVIOUS"
    fi
    install -m 0644 "$SSHD_SOURCE" "$SSHD_TARGET"
  fi

  if ! sshd -t 2>/dev/null; then
    if [ -n "$PREVIOUS" ]; then
      cp -a "$PREVIOUS" "$SSHD_TARGET"
      warn "sshd validation failed; previous drop-in restored."
    else
      rm -f "$SSHD_TARGET"
      warn "sshd validation failed; drop-in removed."
    fi
    fail "sshd configuration rejected"
  fi
  log "sshd configuration validated."

  systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || fail "could not reload sshd"
  log "sshd reloaded."

  sshd -T 2>/dev/null | grep -E '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication)' |
    sed 's/^/[access-hardening] effective: /'

  # Installing the file is not proof it took effect: an earlier drop-in wins.
  local_value() { sshd -T 2>/dev/null | awk -v key="$1" '$1 == key { print $2; exit }'; }
  for expect in "passwordauthentication:no" "permitrootlogin:no" "pubkeyauthentication:yes"; do
    key="${expect%%:*}"
    want="${expect##*:}"
    got="$(local_value "$key")"
    [ "$got" = "$want" ] ||
      fail "effective $key is '$got', expected '$want' (another config file earlier in the sort order overrides it)"
  done
  log "effective settings verified: no password auth, no root login, keys required."

  if [ "$ROLLBACK_SECONDS" -gt 0 ]; then
    rm -f "$CONFIRM_FILE"
    install -d -m 0755 "$(dirname "$CONFIRM_FILE")"
    log "arming a ${ROLLBACK_SECONDS}s rollback: unless $CONFIRM_FILE appears, the drop-in is removed."
    nohup bash -c "sleep $ROLLBACK_SECONDS; [ -f '$CONFIRM_FILE' ] || { rm -f '$SSHD_TARGET'; systemctl reload ssh 2>/dev/null || true; echo 'rolled back sshd hardening' >> /var/log/la-verdu-access-hardening.log; }" \
      >/dev/null 2>&1 &
  fi

  log "verify from a NEW session as $OPERATOR_USER:"
  log "  ssh $OPERATOR_USER@<host> 'sudo -n true && echo ok'"
  log "then confirm with: sudo touch $CONFIRM_FILE"
fi

log "done."
