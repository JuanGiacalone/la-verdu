# VPS hardening and build safety

Bring the live La Verdu VPS (`giacatec-01`, 1 vCPU / 1 GB) to a documented, reproducible host configuration: Docker log rotation and build safety, journald size cap, firewall closing public SSH, and full sshd hardening.

Branch: `chore/vps-hardening` (from `dev` @ `9ae223c`). Applied live over Tailscale in this session.

## Specs

S1. User request, verbatim: "Lets tackle all of these priorities, Tailscale SSH is working OK. Lets create a branch to work this out"

S2. The priorities the user accepted in this thread, from the parent's analysis message: "add `daemon.json` with log rotation, prune the build cache, cap journald (`SystemMaxUse=200M`), build images in CI instead of on the VPS, and close 22 once Tailscale SSH works."

S3. User decision on image builds, superseding the CI part of S2: "Keep building on the VPS, but safely" — defined as "Add BuildKit memory/concurrency limits, a swap bump and automatic cache pruning so a build cannot OOM the box."

S4. User decision on SSH, verbatim: "Full harden: ufw + no root, no password" — "Also run harden-vps.sh: PermitRootLogin no, password auth off, fail2ban, sysctl. Requires a non-root user (owl) with sudo before restarting sshd."

S5. User decision on execution, verbatim: "Apply now on the VPS" — "I apply changes over Tailscale. Restarting Docker will briefly restart the staging stack (a few seconds of downtime)." Stated order: "daemon.json → prune → journald → firewall last."

S6. Observed host facts that the work must respect: live compose project `la-verdu-stage` (api, admin, db) served at `/health/ready` 200 and admin 200; Docker 29.1.3 + Compose v2.40.3; Podman not installed; no `la-verdu.service` systemd unit; no `/etc/docker/daemon.json`; 9.6 GB disk with 4.8 GB free; 512 MB swapfile; `ufw` not installed; SSH 22 reachable as `root` on `0.0.0.0:22`.

S7. Constraint: nothing in this change may break the running stack, the Cloudflare tunnel, or Tailscale access. Every step is verified against `/health/ready` on the Tailscale address before the next starts, and the SSH lockdown (S4) runs last with a dead-man rollback window.

S8. User request, verbatim: "I would like to have a general manual of all the scripts in the repo, with their usage with high detail like a SOP where a person or an agent can troubleshoot or redeploy this app easily." Deliverable: one SOP document covering every script under `scripts/`, detailed enough for a person or an agent to redeploy or troubleshoot without reading the source.

## Tasks

| ID | Spec | Route | Commit |
| --- | --- | --- | --- |
| T1 | S4, S7 | inline: verify `owl` has key-based SSH and passwordless sudo over the tailnet — the hard prerequisite for disabling root login | — (pre-flight) |
| T2 | S2, S5 | inline: add Docker daemon config (log rotation, BuildKit GC policy) to repo + apply and verify stack health | `chore(infra): add docker daemon config with log rotation` |
| T3 | S3 | inline: add build-limits script + prune reclaimable build cache on the host | same commit as T2 |
| T4 | S2 | inline: journald `SystemMaxUse=200M` drop-in, apply and verify | same commit as T2 |
| T5 | S2, S7 | inline: extend `scripts/configure-firewall.sh` with Tailscale direct-connection UDP 41641, apply ufw with dead-man rollback, verify | `feat(scripts): close public SSH and pin ports to the tailnet` |
| T6 | S4, S7 | inline: harden sshd (no root, no password) with verification window, confirm `owl` access before root is removed | `feat(scripts): harden operator access with sudo and sshd drop-in` |
| T7 | S6 | inline: remove leftover install junk from `/opt/la-verdu`, verify stack unchanged | — (host only) |
| T8 | S1 | inline: document applied host state in `docs/vps-hardening.md` + `docs/deployment-production.md` | `docs(ops): document applied VPS host hardening` |
| T9 | S8 | worker: write `docs/scripts-sop.md`, the SOP for every script in `scripts/` | `docs(ops): add the scripts SOP manual` |
| T10 | S4 | inline: apply fail2ban and sysctl from `harden-vps.sh` on the host | folded into T9's commit |
| T11 | S7 | inline: stop fail2ban from banning tailnet addresses (self-lockout) and recover host access | folded into T9's commit |

## Log

L1 (verbatim user request): "Lets tackle all of these priorities, Tailscale SSH is working OK. Lets create a branch to work this out"

L2 (parent analysis that defined the priorities): the runtime analysis recommended adding `/etc/docker/daemon.json` with log rotation, pruning the 776 MB reclaimable build cache, capping journald with `SystemMaxUse=200M`, building images outside the 1 vCPU VPS, and closing port 22 to the world now that Tailscale SSH works.

L3 (decision): image builds stay on the VPS, hardened with BuildKit limits and cache GC; CI-based builds rejected for this round.

L4 (decision): full SSH hardening including `PermitRootLogin no`, gated on verified `owl` access.

L5 (decision): apply live in this session, firewall and sshd last.

L6 (pre-existing repo state): `scripts/configure-firewall.sh` (ufw, Tailscale-aware) and `scripts/harden-vps.sh` (sshd, fail2ban, sysctl) already exist in the repository and had never been run on this host — confirmed by `ufw` being absent and `root` SSH still succeeding.

L7 (evidence, T1): `owl` exists, is in the `sudo` and `docker` groups, and accepts key login over the tailnet. `sudo -n true` failed with "interactive authentication is required", so the operator account had no passwordless elevation. `tailscale debug prefs` reports `RunSSH: false`: Tailscale SSH is not enabled, ordinary OpenSSH over the tailnet is what works, so sshd settings do apply.

L8 (decision, blocking T6): the operator chose passwordless sudo for `owl` followed by `PermitRootLogin no`, over keeping key-only root.

L9 (evidence, T2–T4): applied on `giacatec-01`. `live-restore` was proven by the api container keeping the same `State.StartedAt` (`2026-12-01T23:04:20Z`) across a daemon restart, with `/health/ready` 200 before and after. Disk went from 4.3 GB to 3.6 GB used: the daemon GC policy pruned build cache automatically on restart and a legacy `docker builder prune` reclaimed 309 MB.

L10 (deviation, T3): `docker buildx` was missing, so `builder.gc` and any BuildKit limit had no effect and `docker builder prune --keep-storage` hit the deprecated legacy builder. Installed `docker-buildx` 0.30.1 from the Ubuntu repository and added `/etc/docker/buildkitd.toml` with `max-parallelism = 1`; a real `docker buildx build` succeeded afterwards, proving the config parses. Swap grew from 512 MB to 1.5 GB.

L11 (evidence, T5): ufw applied with a 240 s dead-man switch. Verified from outside: a new SSH session over the tailnet works, `/health/ready` returns 200, public `185.192.124.22:22` times out, and `tailscale ping` reports a direct path through `185.192.124.22:41641` (48 ms) rather than DERP.

L12 (defect found and fixed during T6): the first sshd drop-in was numbered `99-`, but sshd uses the first obtained value for each keyword and cloud images ship `50-cloud-init.conf` with `PasswordAuthentication yes`, so password login survived. Renamed to `00-la-verdu-hardening.conf` and the script now asserts the effective values from `sshd -T` instead of trusting the installed file.

L13 (evidence, T6): verified from fresh connections — `owl` key login plus `sudo -n` works, `/health/ready` 200 through it, `root@` is refused, and password-only auth is refused with only `publickey` offered. Effective settings: `permitrootlogin no`, `passwordauthentication no`, `pubkeyauthentication yes`, `maxauthtries 3`.

L14 (evidence, T7): `/opt/la-verdu` contained three junk files from a botched scripted install (a `less` help dump saved as `e` and `e64`, and a `journalctl` dump named `_integration_installed" = "" ]; then`). Removed; the stack was unaffected. Also learned the deploy directory is **not** a git checkout — deploys copy files and record `.deployed-revision`.

L15 (contract change): `configure-firewall.sh` now leaves 80/443 closed by default (`ALLOW_PUBLIC_WEB=true` reopens them). Nothing on the host listens on 80/443 — the Cloudflare tunnel is outbound and the admin binds to `127.0.0.1` — so the old default was pure attack surface.

L16 (delivery shape): the branch is based on `origin/dev`, not `master`. Our change is 4 commits and 721 changed lines (702 insertions, 19 deletions) across 12 files, each commit under 400 authored lines. The branch also inherits 17 commits that `dev` already had ahead of `master`, which is why a whole-branch diff against `master` looks much larger. Any pull request for this work targets `dev`.

L17 (verbatim user request, after the hardening was applied): "I would like to have a general manual of all the scripts in the repo, with their usage with high detail like a SOP where a person or an agent can troubleshoot or redeploy this app easily."

L18 (independent verification findings, fixed): the verifier returned FAIL. Fixed: the sudo gate accepted a rule restricted to a single command (now proves general elevation by running an arbitrary command as the operator account, pinned by `scripts/test-access-hardening.sh`, observed RED then GREEN); the rollback timer armed after the reload instead of before it; `OPERATOR_USER` was not honored because the sudoers file hardcoded `owl` (now a `__OPERATOR_USER__` template); help output printed shell code; and docs drift on the operator user, the `ssh` unit name, public 80/443, the BuildKit claim, and a "no side effects" promise the code did not keep.

L19 (decision, L18 follow-up): `harden-vps.sh` gained `--skip-upgrade`, `--skip-ssh`, `--skip-services`, `--skip-fail2ban` so its fail2ban and sysctl blocks can be applied on a live host without an unbounded package upgrade or a second competing sshd hardening path. Defaults are unchanged.

L20 (incident, T11): after `harden-vps.sh --skip-upgrade --skip-ssh` configured fail2ban, the operator's own tailnet address was banned and SSH started returning "connection refused" while `tailscale ping` still reached the host. Cause: the jail used `maxretry = 3` with no `ignoreip`, and this session's earlier failed SSH probes (a user enumeration loop plus the deliberate root-login and password-auth refusal tests) tripped it. Because SSH is now reachable only through the tailnet, banning tailnet addresses is a self-lockout with no second door. Fixed in the jail config with `ignoreip = 127.0.0.1/8 ::1 100.64.0.0/10 fd7a:115c:a1e0::/48`. The existing ban is persisted in fail2ban's database and clears only when its `bantime` expires (3600 s) or is removed from the host console.
