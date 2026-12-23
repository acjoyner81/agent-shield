# Contributing

Thanks for helping. The rules below are enforced by branch protection (see
`scripts/setup-branch-protection.sh`), not just by good intentions.

## Ground rules

- **`main` is protected.** No direct pushes. Every change lands through a pull request.
- **One approval is required** before merging, and stale approvals are dismissed when new commits are pushed.
- **CI must be green** before merging (all required checks in `.github/workflows/ci.yml`).
- **Conversations must be resolved** before merging.
- Merges are **squash merges** (linear history); the PR title becomes the commit message, so keep it Conventional Commits.

A solo developer cannot approve their own PR. Either add a reviewer/collaborator,
or use your admin rights to bypass the review requirement while you are learning
(`enforce_admins` is deliberately `false`).

## Branches

Branch off `main`, use kebab-case, and delete the branch after merge:

| Prefix | Use for |
|---|---|
| `feat/<slug>` | new behaviour, e.g. `feat/rate-limit` |
| `fix/<slug>` | bug fix |
| `docs/<slug>` | documentation only |
| `refactor/<slug>` | no behaviour change |
| `test/<slug>` | tests only |
| `ci/<slug>` | pipelines, tooling, dependencies |
| `security/<slug>` | security fixes (keep details out of the PR title until merged) |

## Commits

[Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <summary>

Why this change is needed, if not obvious from the summary.
```

- Types: `feat`, `fix`, `docs`, `style`, `refactor`, `test`, `chore`, `ci`, `security`, `perf`.
- Summary in the imperative mood, lower case, no trailing period ("add rate limit", not "Added rate limit.").
- One logical change per commit; explain the *why* in the body, not the *what*.

## Pull requests

- Fill in the PR template (summary, type of change, how it was tested, checklist).
- Link the issue (`Closes #123`).
- Keep PRs small and reviewable; self-review the diff before requesting a review.
- CI runs on every push and on the PR: tests, lint, type check, security scans, builds, manifest rendering, custom lint, dependency review.
- CODEOWNERS auto-requests a review from the owner of the touched paths.

## Reviewing

Reviewers check: correctness, tests, security (no secrets, no new risky dependencies),
and whether the change matches the issue. Approve, or request changes with a
concrete suggestion. Resolve every conversation before merging.

## License and dependencies

- The project is MIT licensed (`LICENSE`). By contributing you agree your work is released under it.
- New source files may carry an SPDX header (`// SPDX-License-Identifier: MIT`); it is recommended, not required.
- Dependency licenses are enforced in CI by `actions/dependency-review-action` with an allowlist
  (MIT, Apache-2.0, BSD-2/3-Clause, ISC, 0BSD, MPL-2.0, PSF-2.0, Python-2.0, CC0-1.0, Unlicense).
  A copyleft dependency (GPL/AGPL) fails the PR until the allowlist is deliberately changed.

## Before pushing

Run the same checks locally:

```bash
pytest -q
ruff check .
mypy gateway worker                     # advisory
bandit -q -ll -r gateway worker agent_engine mcp_servers tripwire splunk -x '*/tests/*'
python scripts/custom_lint.py
kubectl kustomize deploy/kubernetes/overlays/dev > /dev/null

cd portal-frontend
npm run build
npx tsc -p tsconfig.app.json --noEmit
npx --yes stylelint@16.26.1 "src/**/*.css"
```
