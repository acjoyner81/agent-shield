<!-- Keep the title in Conventional Commits form, e.g. "feat(gateway): add rate limit". -->

## Summary

<!-- What changed and why. Link the issue: Closes #123 -->

## Type of change

- [ ] `feat` new feature
- [ ] `fix` bug fix
- [ ] `docs` documentation
- [ ] `refactor` no behaviour change
- [ ] `test` tests only
- [ ] `ci` pipeline / tooling
- [ ] `security` security fix

## How was it tested?

<!-- Commands you ran, and what you saw. Screenshots for UI changes. -->

## Checklist

- [ ] Tests added or updated, and `pytest -q` passes
- [ ] `ruff check .`, `bandit -q -ll -r gateway worker agent_engine mcp_servers tripwire splunk -x '*/tests/*'` pass
- [ ] `mypy gateway worker` reviewed (advisory until the debt is fixed)
- [ ] Manifests still render: `kubectl kustomize deploy/kubernetes/overlays/<overlay>`
- [ ] Frontend: `npm run build`, `npx tsc -p tsconfig.app.json --noEmit`, `npx stylelint "src/**/*.css"` (in `portal-frontend`)
- [ ] `python scripts/custom_lint.py` passes
- [ ] No secrets or real credentials committed
- [ ] Docs / CHANGELOG updated when behaviour changes
