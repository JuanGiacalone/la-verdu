#!/usr/bin/env bash
# Harden operator access for La Verdu: passwordless sudo for the operator
# account, then sshd settings that remove root and password login.
#
# The two steps are coupled on purpose. Disabling root login without a working
# elevation path locks you out, so this script refuses to install the sshd
# drop-in until it can prove the operator account can run an arbitrary command
# under sudo without a password. A rule restricted to one command does not
# count: it would pass a naive `grep NOPASSWD` check and still leave you unable
# to administer the host.
#
# Safety:
#   - `sshd -t` validates before any reload; a failed validation restores the
#     previous state.
#   - The rollback timer is armed BEFORE the reload, so a failure during the
#     reload or the verification step still rolls back.
#   - Re-running when the state is already applied and effective changes
#     nothing: no reload, no timer, no writes.
#
# Usage:
#   sudo ./scripts/install-access-hardening.sh              # sudo + sshd
#   sudo ./scripts/install-access-hardening.sh --check      # report only
#   sudo ./scripts/install-access-hardening.sh --sudo-only
#   sudo ./scripts/install-access-hardening.sh --sshd-only
#
# Optional env:
#   OPERATOR_USER     (default owl)
#   ROLLBACK_SECONDS  (default 600, 0 disables the timer)
#   SUDO              (default sudo; overridden by tests)
#
# After applying, open a NEW session as the operator account and run
# `sudo -n true`. Then confirm:
#   sudo touch /var/lib/la-verdu/ssh-hardening-confirmed

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SSHD_SOURCE="$REPO_ROOT/infra/host/sshd-la-verdu.conf"
# The 00- prefix is load-bearing: sshd uses the FIRST value it obtains for each
# keyword, and cloud images ship 50-cloud-init.conf setting
# `PasswordAuthentication yes`. A 99- prefix loses to it.
SSHD_TARGET="/etc/ssh/sshd_config.d/00-la-verdu-hardening.conf"
LEGACY_SSHD_TARGET="/etc/ssh/sshd_config.d/99-la-verdu-hardening.conf"
SUDOERS_SOURCE="$REPO_ROOT/infra/host/sudoers-operator-nopasswd"
SUDOERS_TARGET="/etc/sudoers.d/90-la-verdu-operator-nopasswd"
CONFIRM_FILE="/var/lib/la-verdu/ssh-hardening-confirmed"
SSHD_CONFIG="/etc/ssh/sshd_config"

OPERATOR_USER="${OPERATOR_USER:-owl}"
ROLLBACK_SECONDS="${ROLLBACK_SECONDS:-600}"
SUDO="${SUDO:-sudo}"

CHECK_ONLY=false
APPLY_SUDO=true
APPLY_SSHD=true

log() { echo "[access-hardening] $*"; }
fail() { echo "[access-hardening] ERROR: $*" >&2; exit 1; }
warn() { echo "[access-hardening] WARN: $*" >&2; }

usage() {
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "${BASH_SOURCE[0]}"
}

for arg in "$@"; do
  case "$arg" in
    --check) CHECK_ONLY=true ;;
    --sudo-only) APPLY_SSHD=false ;;
    --sshd-only) APPLY_SUDO=false ;;
    -h | --help)
      usage
      exit 0
      ;;
    *) fail "unknown argument: $arg" ;;
  esac
done

[ "$CHECK_ONLY" = "true" ] || [ "$(id -u)" -eq 0 ] || fail "this script must run as root (use sudo)"

# ---------- helpers ----------

# Prove general elevation, not merely that some NOPASSWD rule exists.
# `sudo -l` output is not trustworthy here: a rule restricted to a single
# command also contains "NOPASSWD". Running an arbitrary command as the
# operator account with prompts disabled is the only check that cannot be
# satisfied by a restricted rule.
has_nopasswd_sudo() {
  "$SUDO" -n -u "$OPERATOR_USER" "$SUDO" -n true >/dev/null 2>&1
}

effective_value() {
  sshd -T 2>/dev/null | awk -v key="$1" '$1 == key { print $2; exit }'
}

# Every setting the drop-in promises is actually in effect.
settings_ok() {
  [ "$(effective_value passwordauthentication)" = "no" ] || return 1
  [ "$(effective_value permitrootlogin)" = "no" ] || return 1
  [ "$(effective_value pubkeyauthentication)" = "yes" ] || return 1
  return 0
}

render_sudoers() {
  sed "s|__OPERATOR_USER__|$OPERATOR_USER|g" "$SUDOERS_SOURCE"
}

arm_rollback() {
  [ "$ROLLBACK_SECONDS" -gt 0 ] || return 0
  install -d -m 0755 "$(dirname "$CONFIRM_FILE")"
  rm -f "$CONFIRM_FILE"
  log "arming a ${ROLLBACK_SECONDS}s rollback: unless $CONFIRM_FILE appears, the drop-in is removed."
  nohup bash -c "sleep $ROLLBACK_SECONDS; [ -f '$CONFIRM_FILE' ] || { rm -f '$SSHD_TARGET'; systemctl reload ssh 2>/dev/null || true; echo 'rolled back sshd hardening at \$(date -Is)' >> /var/log/la-verdu-access-hardening.log; }" \
    >/dev/null 2>&1 &
}

# ---------- report ----------
id "$OPERATOR_USER" >/dev/null 2>&1 || fail "operator account does not exist: $OPERATOR_USER"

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
  if settings_ok; then
    log "sshd settings effective: no password auth, no root login, keys required"
  else
    warn "sshd settings are not fully in effect"
  fi
  grep -Eq '^Include[[:space:]]+/etc/ssh/sshd_config\.d/\*\.conf' "$SSHD_CONFIG" ||
    warn "$SSHD_CONFIG does not include /etc/ssh/sshd_config.d/*.conf; the drop-in would be ignored"
  exit 0
fi

# ---------- passwordless sudo ----------
if [ "$APPLY_SUDO" = "true" ]; then
  rendered="$(render_sudoers)"
  if [ -f "$SUDOERS_TARGET" ] && [ "$rendered" = "$(cat "$SUDOERS_TARGET")" ]; then
    log "$SUDOERS_TARGET already up to date."
  else
    log "installing passwordless sudo for $OPERATOR_USER..."
    printf '%s\n' "$rendered" >"$SUDOERS_TARGET"
    chmod 0440 "$SUDOERS_TARGET"
    if ! visudo -c >/dev/null; then
      rm -f "$SUDOERS_TARGET"
      fail "sudoers validation failed; drop-in removed"
    fi
    log "installed $SUDOERS_TARGET and validated it with visudo."
  fi
fi

has_nopasswd_sudo ||
  fail "$OPERATOR_USER cannot run an arbitrary command under sudo without a password; refusing to disable root login"

# ---------- sshd ----------
if [ "$APPLY_SSHD" = "true" ]; then
  grep -Eq '^Include[[:space:]]+/etc/ssh/sshd_config\.d/\*\.conf' "$SSHD_CONFIG" ||
    fail "$SSHD_CONFIG does not include sshd_config.d; add the Include and re-run"

  NEED_CHANGE=false
  cmp -s "$SSHD_SOURCE" "$SSHD_TARGET" || NEED_CHANGE=true
  [ -f "$LEGACY_SSHD_TARGET" ] && NEED_CHANGE=true
  settings_ok || NEED_CHANGE=true

  if [ "$NEED_CHANGE" = "false" ]; then
    log "sshd hardening already installed and effective; nothing to do."
  else
    log "installing the sshd drop-in..."
    # A pre-rename copy that sorted too late to take effect.
    if [ -f "$LEGACY_SSHD_TARGET" ]; then
      rm -f "$LEGACY_SSHD_TARGET"
      log "removed superseded $LEGACY_SSHD_TARGET"
    fi

    PREVIOUS=""
    if [ -f "$SSHD_TARGET" ]; then
      PREVIOUS="$(mktemp)"
      cp -a "$SSHD_TARGET" "$PREVIOUS"
    fi
    install -m 0644 "$SSHD_SOURCE" "$SSHD_TARGET"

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

    # Arm before reloading: a failure below must still roll back.
    arm_rollback

    systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || fail "could not reload sshd"
    log "sshd reloaded."

    settings_ok ||
      fail "effective settings are wrong (passwordauthentication=$(effective_value passwordauthentication), permitrootlogin=$(effective_value permitrootlogin)); another config file earlier in the sort order overrides the drop-in"

    sshd -T 2>/dev/null | grep -E '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication)' |
      sed 's/^/[access-hardening] effective: /'

    log "verify from a NEW session as $OPERATOR_USER:"
    log "  ssh $OPERATOR_USER@<host> 'sudo -n true && echo ok'"
    log "then confirm with: sudo touch $CONFIRM_FILE"
  fi
fi

log "done."
