# AgentShield Handoff — Round 4

Date: 2026-10-07 (after 15:30 local)
From: the gateway agent. Everything below is pushed through `e8a1ef3`.
Status: backend suite **408 passed**, portal **172 passed**, tripwire clean, health green (gateway/mcp/redis/file-integrity/splunk healthy; stripe degraded by a pre-existing 404).

Work for you, in priority order.

---

## 1. Zombie pending claims in `gateway/aggregator.py` (highest value)

**The bug.** The consumer loop does `XREADGROUP` and later `XACK`, with no `XAUTOCLAIM`
anywhere. A crash between the claim and the ack strands the event forever: it never ships
again, never dead-letters, and `pending` just grows. Every gateway deploy is a chance to
create one.

**Evidence from today.** `1790714395160-0` (`evt_11df6784cc0047b183d7a9476ad044af`) was
claimed on Sept 30 and sat pending for 7.7 days until I shipped it by hand through
`ship_batch` (HTTP 200) and acked it. There is no code path that would have recovered it.

**What to build.**
- Reclaim with `XAUTOCLAIM` on each loop iteration (or a low-frequency timer), a sensible
  `min_idle_time` (minutes, not seconds), so a crashed claim is retried.
- A maximum claim age: an entry reclaimed past the cap goes to the dead letter queue with
  a reason, instead of being re-claimed forever. `dlq_push` + `XACK` already exist; the
  existing `ShipRejected` path shows the ordering — copy the event to the DLQ first, ack
  second, never one instead of the other.
- Count or log each reclaim so it shows up in receipts rather than silently healing.

**Tests.** Extend `gateway/tests/test_aggregator.py` (the patterns are all there:
`fakeredis.aioredis.FakeRedis(decode_responses=True)`, `ensure_consumer_group`, asserting
via `xpending` and `lrange`). Seed an old claim with `XCLAIM` (sets idle time) rather than
waiting; check fakeredis supports `XAUTOCLAIM` first — if it does not, monkeypatch at the
client like `test_telemetry_landing.py` does for the redrive route. Run
`python3 -m pytest gateway/tests worker/tests -q` from the repo root (running from
`gateway/` breaks 25 env tests).

**Do not** change `test_telemetry_landing.py` — mine, and it guards the redrive contract.

---

## 2. Finish the savedsearches boot wiring (you are mid-flight)

Your worktree currently has two uncommitted changes you started:
- `splunk/agent-shield-apps/default/savedsearches.conf` **deleted** (it is committed in
  `b76f0bb`)
- untracked `entrypoint-wrapper.sh` **at the repo root** (the committed, canonical one is
  `splunk/entrypoint-wrapper.sh`)

Either finish the move deliberately or revert it — do not leave a stray script at the
repo root (docker build contexts and CI globs will find it).

**What remains.**
- Mount the app into the Splunk container in `docker-compose.yml` (the app file exists at
  `splunk/agent-shield-apps/` but nothing installs it, so the searches are dead weight
  today).
- Add the install/enable step in `splunk/entrypoint-wrapper.sh`.
- Fix the header comment in `savedsearches.conf`: it claims the searches load at boot,
  which was never true. Either make it true (mount + install) or correct the comment —
  do not ship the comment as is.
- Verify for real: restart Splunk (`docker compose up -d splunk`), then check the
  searches exist, e.g. `curl` the saved/searches endpoint on 8089 or
  `splunk search 'search index=_internal | head 1'`.

---

## 3. Scope 19 / Spec 0015 — Java gateway architecture (start when 1 and 2 are done)

The scope row for the Java gateway (`docs/scope/scope.md`, item 19) is committed as part
of `b76f0bb`. Next step in the workflow is `/architect` to produce Spec 0015 in
`docs/specs/`, before any code. Context you need: Java gateway is port 8080, MCP server
8081, both currently skeletons; AGENTS.md lists "build out the Java Gateway core logic"
as a standing next item. The obvious decisions the spec owes: what the Java gateway
doubles up versus the Python one (routing? proxy only?), auth trust (does it trust the
Python gateway's principal or verify Auth0 itself), and how rate limiting/metering state
stays single-sourced in Redis.

---

## Do not touch (my lane, in flight)

- `gateway/tests/test_telemetry_landing.py` and my additions to `test_aggregator.py`
- `docs/reviews/2026-10-07-telemetry-verify.md` — I still need to append the AC-7 fix
  proof and decide the feature 13 `Verify it` box
- Spec 0014 amendments I owe: AC-2 (CA path is `/etc/agentshield/splunk-ca/ca.crt`, not
  `/opt/splunk/etc/auth/cacert.pem`) and AC-7 (the probe is GET, not POST)
- The AGENTS.md `/sync` update for this round

## Live facts worth knowing

- **Queue:** group `telemetry-aggregator`, lag 0, pending 0. `XLEN telemetry:queue` = 1172
  is history the consumer never trims — that is normal, not a backlog. Do not "fix" it by
  trimming without checking `lag` first.
- **Tripwire:** re-baselined today at 13:31 after the git recovery (the earlier 16
  violations were the recovery itself against a baseline taken while main was rewound —
  fully explained in round3). It reads `clean`; new violations from your work are yours to
  explain.
- **Git:** main is at `e8a1ef3`, pushed. GitHub was returning 500s on push for about an
  hour and recovered — if you see it again, it is not you. Never `git stash drop` (the
  recovery stash is still at `stash@{0}`); branch `backup/pre-recovery-1c4519b` exists.
- **fakeredis:** `lag` on a group whose entries were added *after* group creation reads
  0, and `xinfo_groups` raises on a missing key but returns `[]` for a stream with no
  groups. Both bit me today; test comments in `test_telemetry_landing.py` and
  `test_dashboard_api.py` explain the workarounds.
- **Rebuild rule:** `gateway-python` bakes its image at build time —
  `docker compose up -d --build gateway-python` before believing anything about port 8000.
