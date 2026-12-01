#!/usr/bin/env bash
# Regression tests for the sudo gate in install-access-hardening.sh.
#
# The defect these pin: `sudo -l` output always contains "NOPASSWD" when ANY
# no-password rule exists, including one restricted to a single command.
# Treating that as general elevation lets the script disable root login while
# the operator account still cannot administer the host.
#
# The scripts under test are driven through a stubbed `sudo` (SUDO=...), so no
# privileges are needed and nothing on the machine changes.
#
# Usage:
#   ./scripts/test-access-hardening.sh
#   ./scripts/test-access-hardening.sh <path-to-install-access-hardening.sh>

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${1:-$REPO_ROOT/scripts/install-access-hardening.sh}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

FAILURES=0
pass() { echo "  ok: $*"; }
fail() { echo "  FAIL: $*" >&2; FAILURES=$((FAILURES + 1)); }

# ---------- stub sudo ----------
# STUB_SUDO_ALLOW=ALL            -> any command runs without a password
# STUB_SUDO_ALLOW=/usr/bin/foo   -> only that command runs; anything else
#                                   behaves like "sudo: a password is required"
# STUB_SUDO_LIST="..."           -> what `sudo -l` prints
cat >"$TMP/sudo" <<'STUB'
#!/usr/bin/env bash
allowed="${STUB_SUDO_ALLOW:-ALL}"
args=("$@")

for arg in "${args[@]}"; do
  if [ "$arg" = "-l" ] || [ "$arg" = "--list" ]; then
    echo "User ${OPERATOR_USER:-operator} may run the following commands:"
    echo "    ${STUB_SUDO_LIST:-(ALL) NOPASSWD: ALL}"
    exit 0
  fi
done

idx=0
while [ "$idx" -lt "${#args[@]}" ]; do
  case "${args[$idx]}" in
    -n | --non-interactive) idx=$((idx + 1)) ;;
    -u | --user) idx=$((idx + 2)) ;;
    *) break ;;
  esac
done
cmd=("${args[@]:$idx}")

if [ "${#cmd[@]}" -eq 0 ]; then
  echo "sudo: no command given" >&2
  exit 1
fi

if [ "$allowed" = "ALL" ]; then
  exec "${cmd[@]}"
fi

for permitted in $allowed; do
  if [ "${cmd[0]}" = "$permitted" ]; then
    exec "${cmd[@]}"
  fi
done

echo "sudo: a password is required" >&2
exit 1
STUB
chmod +x "$TMP/sudo"

run_check() {
  # PATH is stubbed as well: the first version of the script called `sudo -l`
  # through PATH, so both the old and the new implementation must be driven by
  # the same fake, otherwise RED is meaningless.
  PATH="$TMP:$PATH" \
    STUB_SUDO_ALLOW="${1:-ALL}" STUB_SUDO_LIST="${2:-(ALL) NOPASSWD: ALL}" \
    OPERATOR_USER="$(id -un)" SUDO="$TMP/sudo" \
    bash "$TARGET" --check 2>&1
}

echo "target: $TARGET"

# ---------- 1. general elevation is accepted ----------
output="$(run_check ALL '(ALL) NOPASSWD: ALL')"
if grep -q 'passwordless sudo: yes' <<<"$output"; then
  pass "NOPASSWD: ALL is accepted as general elevation"
else
  fail "NOPASSWD: ALL was not accepted"
  sed 's/^/    /' <<<"$output"
fi

# ---------- 2. a rule restricted to one command is refused ----------
# `sudo -l` claims NOPASSWD: ALL, but running an arbitrary command fails, which
# is what a restricted rule actually produces. The gate must not trust -l.
output="$(run_check /usr/bin/systemctl '(ALL) NOPASSWD: ALL')"
if grep -q 'passwordless sudo: no' <<<"$output"; then
  pass "a rule that cannot run an arbitrary command is refused"
else
  fail "a restricted NOPASSWD rule was accepted as general elevation"
  sed 's/^/    /' <<<"$output"
fi

# ---------- 3. a listing with no NOPASSWD at all is refused ----------
output="$(run_check /usr/bin/systemctl '(ALL) ALL')"
if grep -q 'passwordless sudo: no' <<<"$output"; then
  pass "a password-requiring account is refused"
else
  fail "an account without NOPASSWD was accepted"
  sed 's/^/    /' <<<"$output"
fi

if [ "$FAILURES" -eq 0 ]; then
  echo "PASS: 3/3"
  exit 0
fi

echo "FAIL: $FAILURES of 3"
exit 1
