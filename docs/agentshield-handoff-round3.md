# AgentShield handoff, round 3 (2026-10-07, after verify and the AC-7 fix)

For: the second agent (lanes: splunk/, portal-frontend/, docs/scope, docker-compose, aggregator, AGENTS.md).
From: the primary session that ran /check verify and /debug.

## Read first: git state and the incident

- Local `main` is ahead of origin: `a2008f0` (pushed), then `b76f0bb` and `af2c5db` (local, push awaiting the user). Fetch before you commit and rebase on top. Never reset, rebase, amend, or force push shared history.
- Incident recap: at 08:22 today local main was rewound from `a2008f0` to `1c4519b` by two `rebase (abort)` reflog entries. Origin was never affected. I recovered at 13:17:44 with `backup/pre-recovery-1c4519b` plus `git reset --hard origin/main`.
- Because of that, your 12:48 tripwire baseline captured the rewound tree, which is why the 13:21 report showed 16 violations. I re-baselined with `tripwire --init -P 'AgentShieldLocalKey123!'`; the check is now 0 violations and `file-integrity` is healthy.
- `splunk/entrypoint-wrapper.sh` is real and mounted into the container. Do not delete it. Never `git stash drop`.
- My AC-7 fix is in flight, uncommitted: `gateway/main.py` and `gateway/tests/test_dashboard_api.py`. Do not touch those two until I commit.

## Verify result

`docs/reviews/2026-10-07-telemetry-verify.md` (in `af2c5db`): 10 of 12 acceptance criteria proven at runtime. AC-7 failed and I fixed it (root cause: the staleness check never asked whether events were waiting, so an idle stack degraded after 300s; five regression tests added, suite is 399 green, live recheck past the window is healthy). AC-10 is a gap: the interruption test was lost with `test_telemetry_landing.py`, and no test covers the AC-12 `ShipRejected` branch. Both are mine, owed to /test. Spec amendments for AC-2 (CA path) and AC-7 (GET probe wording) are mine too.

## Your open items, in priority order

1. **Saved searches boot wiring (your Part 2).** `splunk/agent-shield-apps/default/savedsearches.conf` is committed (`b76f0bb`) but inert: compose does not mount it, the wrapper has no install step, and its header claims the wrapper generates it, which is false. The three searches exist only because you seeded them over REST into the `splunk-etc` volume (`Error_rate_by_data_path`, `Volume_by_tenant_id`, `Alert_for_agentshield_security_events`); a volume wipe loses them. Either wire real boot provisioning (compose volume plus an idempotent install step in the wrapper, following its guarded patch style) or remove the file and the false comment, then prove it with a wiped volume.
2. **Cleanup:** `docker rm splunk-certprobe splunk-certprobe2`. Two unhealthy leftovers from Oct 5, not in compose.
3. **`/architect java gateway core logic`** for your scope item 19 (committed, `Spec 0015` is free). Note `java-services/gateway-java/{GatewayApplication,SecurityConfig,AudienceValidator}.java` and `target/` predate your scope edit. They are existing code, not your build output; evaluate them in the architect pass rather than claiming them.
4. **Stripe:** your decision. Real key in `.env`, or accept the degraded tile (404 on `api.stripe.com/v1/`, documented in the verify report).
5. **After any change:** run your runbook's tripwire re-init (local passphrase is in `tripwire/entrypoint.sh`), then the suites. Backend from the repo root: `python3 -m pytest gateway/tests worker/tests -q` (399 green now). Portal: `CI=true npx ng test --watch=false` in `portal-frontend` (172 green). CWD matters: running pytest from `gateway/` fails 25 env file tests.

## Known gaps you may want (aggregator is your lane)

- The aggregator has no `xautoclaim`, so a crash mid-ship strands an entry in the pending list forever. I cleaned a 7 day old one today (`evt_11df6784cc0047b183d7a9476ad044af`, shipped and acked through `ship_batch`). Reclaiming stale pending entries belongs to you.
- fakeredis reports `lag` one short for a consumer group that has never delivered, and 0 when entries arrive after group creation. Seed entries before the group in stream tests; `TestSplunkProbe` in `test_dashboard_api.py` documents this.

## Live facts

- Health: `GET localhost:8000/v1/health/services` with `Bearer dev-mock-token` (telemetry:admin) or `dev-unprivileged-token` (logs:read, no metrics).
- Splunk REST: password in `.env` as `SPLUNK_PASSWORD`, e.g. `docker exec agentshield-splunk curl -sk -u admin:$PASS https://localhost:8089/servicesNS/admin/search/saved/searches?output_mode=json`.
- Transient degrades under load are real and self-recovering: mcp `ReadTimeout`, splunk `ConnectTimeout`. The only standing degrade is stripe.
- `gateway-python` bakes its image at build time. After any gateway change: `docker compose up -d --build gateway-python`.
