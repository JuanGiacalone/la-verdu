# Staging IPv6 egress fix

Restores outbound HTTPS from the staged API container so Gemini and WhatsApp calls stop failing.
Runtime evidence: the host has IPv6-only internet; Docker bridge networks had no IPv6 route and container requests failed with `ENETUNREACH`/`EAI_AGAIN`.

## Specs

S1. `{"model": "gemini-3.5-flash-lite","stage": "request","errorName": "TypeError"}`
S2. `{"stage": "message_processing","callStage": "request","errorName": "WhatsAppCallError","operation": "sendText","messageType": "text","errorCauseName": "TypeError"}`
S3. "Enable Docker IPv6"
S4. "After a new test message we have these to errors"

## Tasks

- T1 (S1): Classify text LLM fetch failures instead of leaking raw TypeError — route: inline — commit: 54f8dba
- T2 (S3): Enable Docker IPv6 and MagicDNS in the host daemon config — route: inline — commit: a21142f
- T3 (S3): Attach staging compose services to an IPv6-enabled network — route: inline — commit: a21142f
- T4 (S2, S3): Apply host config, rebuild and recreate staging services — route: inline — commit: 5ec6880
- T5 (S1, S2, S4): Verify external HTTPS from the API container and replay a test message — route: inline — commit: 5ec6880
- T6 (S3): Document the IPv6 egress setup in the staging runbook — route: inline — commit: 5ec6880

## Log

L1: After a new test message we have these to errors: {"model": "gemini-3.5-flash-lite", "stage": "request", "errorName": "TypeError"} and {"stage": "message_processing", "callStage": "request", "errorName": "WhatsAppCallError", "operation": "sendText", "messageType": "text", "errorCauseName": "TypeError"}
L2: User selected “Enable Docker IPv6” for the outbound-network fix.
L3: Probe evidence: `docker run --rm --network laverdu-ipv6-probe --dns 100.100.100.100 node:22-alpine node -e "fetch('https://graph.facebook.com/')..."` returned STATUS 400 (TLS reached the host) while the same probe on `la-verdu-stage_default` failed with ENETUNREACH.
L4: T1 implemented in 54f8dba; T2/T3 in a21142f; T6 in fb30dae. Focused API tests 9/9, full workspace tests 104/104, API typecheck and targeted Biome passed. Docker daemon config on the host is semantically identical to `infra/host/docker-daemon.json`.
L5: GitHub CI for 5ec6880 passed all jobs. Revision 5ec6880 deployed: daemon config applied, both images rebuilt with host-network, stack recreated on `la-verdu-stage_app` (IPv4 + IPv6), old empty `la-verdu-stage_default` removed. From the API container, `https://graph.facebook.com/` returned 400 and `https://generativelanguage.googleapis.com/` returned 404 — both prove outbound TLS now works. Health API 200/database ok, admin 200, webhook 403, `.deployed-revision` = 5ec6880. A real WhatsApp replay still requires an inbound message from Meta.
