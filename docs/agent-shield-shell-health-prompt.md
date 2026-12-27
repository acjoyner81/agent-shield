Fix a bug in the AgentShield Angular portal. Repo: /Users/anthonyjoyner/Documents/Projects/agent-shield
Read AGENTS.md first, then portal-frontend/AGENTS.md if it exists. Follow the /develop, /test
and /check skills. Do not run /architect, the design decision is already made below.

## Work in isolation first

Another agent is working in the same repo RIGHT NOW on auth0/ and gateway/auth.py.
Do not edit, and do not let git touch: gateway/**, auth0/**, tripwire/**,
docker-compose.yml, or anything at the repo root.

Do NOT push, and do NOT commit to main. Create a branch like
fix/shell-health-status and commit there. Never run "git push" at all.

## The bug

The topbar status pill on every page except the Overview shows
"Checking system health…" forever and never resolves.

## Root cause, already verified. Do not re-diagnose from scratch, confirm it and fix it.

1. portal-frontend/src/app/app.ts:35 reads this.telemetry.health()?.overall to compute
   the topbar label via the healthLabel computed (app.ts:31-40).
2. The health signal is only ever written by fetchServiceHealth() in
   core/services/telemetry.service.ts:145-152.
3. fetchServiceHealth() is only called from refreshDashboard() (telemetry.service.ts:157).
4. refreshDashboard() / startAutoRefresh() are only invoked by
   features/dashboard/dashboard.component.ts:178-179, which runs only when the Dashboard
   component is rendered.
5. Therefore on /pricing, /logs and /keys nothing ever fetches service health, the signal
   stays undefined, and healthLabel() takes the "overall === undefined" branch forever.

The dashboard works purely because it is the one page that happens to trigger the fetch.
That is the actual design flaw: shell level state is being fetched by whichever page
renders first.

## What to build

Health is shell level state, so the shell should own it. Make App fetch service health
itself once on init, and keep it fresh on the existing refresh interval, so .top-status is
correct on every route regardless of which page is mounted.

Be careful with these details, they are the traps:

- telemetry.service.ts already has a single interval handle (refreshHandle) and
  stopAutoRefresh() clears it. If the shell starts its own interval while the Dashboard
  also calls startAutoRefresh(), you will either double fetch or have the shell's
  teardown cancel the Dashboard's timer. Decide deliberately which component owns the
  interval and make the other one stop duplicating it. Do not leave two independent
  setInterval calls alive.
- App is the root component, so its lifetime is the whole session. If you start an
  interval, decide whether it needs an OnDestroy at all, and make sure it is cleaned up
  so tests do not leak timers between specs.
- The Dashboard's manual refresh button (dashboard.component.ts:18) must keep working.
  It calls refreshDashboard(), which fetches BOTH usage summary and service health. Do not
  break that, and do not silently change its behaviour for existing dashboard specs.
- The existing three states in healthLabel (unknown / stale / healthy-or-degraded) are
  deliberate and documented in the comment at app.ts:23-30. A static "All systems
  operational" is called out there as the exact failure this project keeps hitting. Keep
  all three states and keep that reasoning intact.

## Verify by driving the real app, not by asserting

The unit tests must stay green: cd portal-frontend && npx ng test --watch=false
--browsers=ChromeHeadless  (149 passing at the moment; your change should not lose any).

Then actually prove the topbar resolves off the Dashboard. The shell is behind the stock
Auth0 authGuardFn with no dev bypass, so driving it in a browser needs a real Auth0 account
in tenant dev-zymaiayb0afkpn7n. The API it calls is reachable without a browser:
curl -s -H "Authorization: Bearer dev-mock-token" http://localhost:8000/v1/health/services
returns the payload. Note gateway-python bakes its source into the image with no source
volume, so run "docker compose up -d --build gateway-python" before trusting anything on
port 8000, and do not rebuild containers beyond that.

There is a browser automation skill available. Use it, or otherwise show real evidence
that /pricing shows a resolved status rather than the pending one. A passing unit test that
only asserts the pending label is not evidence of a fix.

## Add tests

Cover: the topbar label resolves to a real state once health data arrives, and the shell
triggers the health fetch without the Dashboard being mounted. Follow the existing spec
style in app.spec.ts.

## Conventions

Comments in this repo explain WHY a non obvious thing is the way it is, including the
mistake that motivated them. That is the house style and it is deliberate, see
telemetry.service.ts and tripwire/entrypoint.sh for examples. Match it. No emojis.

Report back: what you changed, the evidence that /pricing now resolves, the test count
before and after, and the branch name. Do not push.
