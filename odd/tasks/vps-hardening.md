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

S9. User request, verbatim: "Lets fix both please" — referring to the two public-exposure defects reported after testing the Cloudflare tunnel: (a) the tunnel ingress path rule is unreachable because the catch-all hostname rule precedes it, and (b) the Cloudflare Access bypass is prefix- and case-insensitive while nginx locations are case-sensitive, so `/WEBHOOKS/WHATSAPP` returned the admin SPA with HTTP 200 and no login.

S10. Constraint for S9: Cloudflare Access remains the only authentication for `/admin/*`, by explicit user decision ("`/admin` is already behind cloudflare access and I dont think it needs a session"). The origin-side guard must therefore close the case-insensitivity gap without adding session handling.

S11. User request, verbatim: "Lets fix this pending states please push and merge to dev to solve the two of them, I will search myself how to solve review-risk issue" — then "Done fixed the review risk, proceed with both now thanks", authorizing both the native review and a release that brings the host from `60fde7bc` up to `dev`.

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
| T12 | S9, S10 | inline: guard the webhook prefix at the origin in `apps/admin/nginx.conf`, rebuild and deploy the admin image, verify loopback and public | `fix(admin): refuse lookalike paths under the public webhook prefix` |
| T13 | S9 | inline: document the tunnel origin, the ingress ordering trap and the Access bypass casing in the SOP; the ingress edit itself is a dashboard action | `docs(ops): document public exposure, tunnel origin and access bypass` |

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

L21 (public exposure testing, T12/T13): the tunnel origin was `https://localhost:80`, which failed twice — nothing listens on host port 80, and the admin serves plain HTTP, so cloudflared logged `dial tcp 127.0.0.1:80: connect: connection refused` for every request to `laverdu.giacatec.com.ar`. Corrected by the user to the ingress shown in cloudflared config v6: the catch-all hostname maps to `http://127.0.0.1:8080`, and a `path: /webhooks/whatsapp` rule maps to `http://100.78.223.116:3000`. Verified after the change: `/`, `/admin/`, `/admin/ops/status`, `/metrics` and `/api/branches` all 302 to the Access login; `POST /webhooks/whatsapp` returns the API's own `403 {"error":"Invalid signature"}`; `..` and `%2F..%2F` traversal attempts land back behind Access.

L22 (defect, T12): two residual problems. The `path` ingress rule is dead because cloudflared matches top-down and the catch-all hostname rule precedes it, so the webhook actually reaches the API through nginx — harmless but misleading. And the Access bypass is prefix- and case-insensitive while nginx locations are case-sensitive, so `/WEBHOOKS/WHATSAPP` returned `200 text/html` (667 bytes, the admin `index.html`) with no login, and `/webhooks/whatsapp/extra` plus `/webhooks/WhatsApp` reached the origin with 404s. Fixed at the origin in `apps/admin/nginx.conf` with an exact-match proxy for `/webhooks/whatsapp` and a case-insensitive `return 404` for anything else under that prefix. The dead ingress rule is a Cloudflare dashboard edit the tunnel owner must make; the tunnel is token-managed, so ingress is not editable from the host.

L23 (build blocker, diagnosed not guessed): the admin image build failed twice at the same ~142 s with `npm error Exit handler never called!`. It was not memory, and scoping the install (`npm ci --workspace @la-verdu/admin`) did not change the timing. A probe container with `--loglevel=verbose` showed the real error: `npm http fetch GET ... attempt 3 failed with EAI_AGAIN`. Cause: the host resolver is Tailscale MagicDNS (`nameserver 100.100.100.100`, `search taild4e7d8.ts.net`), Docker copies that into containers, and `100.100.100.100` only exists on the host's `tailscale0`. Containers on a compose network still resolve because Docker's embedded DNS runs on the host side, but the default bridge and BuildKit `RUN` steps cannot — which is exactly why only builds failed. Fixed with `"dns": ["1.1.1.1", "8.8.8.8"]` in `infra/host/docker-daemon.json`; verified that a bridge container resolves `registry.npmjs.org` again and that the API still resolves `db` and external names. The scoped `npm ci` was kept: the admin has no `@la-verdu/*` dependency and installing 488 packages to build it was never justified on a 1 vCPU / 1 GB host.

L24 (release pre-flight, S11): the first release attempt was stopped before touching the host. `apps/api` declares `@la-verdu/domain` and `@la-verdu/messages-es-ar`, but `Dockerfile.api` copied only the print-render manifest and the lockfile had never learned about either workspace, so `npm ci` rejected the tree and the api image could not be built from `dev` at all. Fixed in `8103e86` (two COPY lines plus a regenerated lockfile, which also restores CI). Pre-flight also established that the range adds no migrations, no required environment variables and no compose changes, so the release is a rebuild and restart.

L25 (release executed): backup taken first with `pg_dump -Fc` (54 KB, 135 objects verified through `pg_restore -l`; unencrypted because the root keyring has no GPG key, so it stays 0600 locally and still needs the encrypted offsite copy the policy requires). Both images rebuilt on the host (`api` 673 MB in 68 s, `admin` 103 MB), migrated with the new image (no-op), then api and admin recreated. Verified: containers run the freshly built image IDs, `api_ready` 200 on the tailnet IP, `admin_root` 200, lookalike `/WEBHOOKS/WHATSAPP` 404, `POST /webhooks/whatsapp` 403, `guard_lines` 1, public hostname still 302 to Access except the webhook. `.deployed-revision` now records `8103e866b9e7bcb345071ba0aee438a9e37b0274`.

L26 (two self-inflicted incidents during the release, both now documented in the SOP):
- `docker compose run` read the heredoc that bash was executing from stdin, swallowing the rest of the deploy script after the migrate step. Nothing was recreated and the marker stayed put, so the failure was visible rather than silent. Fix: run deploy scripts from a file on disk, and pass `-T` plus `</dev/null` to `compose run`.
- Recreating the api without `TAILSCALE_BIND_IP` published it on `127.0.0.1:3000` instead of the tailnet address, because `prod.tailscale.yml` maps `"${TAILSCALE_BIND_IP:-127.0.0.1}:3000:3000"` and that variable lives nowhere in `.env`. The app stayed reachable through the tunnel (nginx proxies over the compose network), so it failed quietly while breaking the print-agent and any ingress rule aimed directly at `http://<TAILSCALE_IP>:3000`. Detected by checking `docker port` and the health probe on the tailnet IP, then corrected with `TAILSCALE_BIND_IP` exported and `sudo -E`.
- Also learned: `curl` inside a `set -e` wait loop exits 7 while a fresh container is still starting, which aborted one attempt before the health check had a chance to pass. Use `code=$(curl ... || echo 000)`.
