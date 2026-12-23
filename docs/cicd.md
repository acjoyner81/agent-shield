# CI/CD

How code gets from a laptop to OpenShift, and how to learn the process.

## The two halves

| | CI (continuous integration) | CD (continuous delivery/deployment) |
|---|---|---|
| Question | "Is this change safe to merge?" | "Is this change safe to run?" |
| Trigger | every push and PR | push to `main` (or manual) |
| Needs a cluster | no | yes |
| Fails should | block the merge | roll back |
| Workflow | `.github/workflows/ci.yml` (+ `codeql.yml`) | `.github/workflows/cd-openshift.yml` |

## GitHub Actions vocabulary

- **Workflow** — a YAML file in `.github/workflows/`.
- **Trigger (`on:`)** — when it runs (push, pull_request, schedule, workflow_dispatch).
- **Job** — a unit that runs on one **runner** (fresh VM); jobs run in parallel unless `needs:` says otherwise.
- **Step** — a shell command (`run:`) or a reusable action (`uses:`).
- **Matrix** — run the same job once per value (e.g. one per Java service or K8s overlay).
- **Secret / Environment secret** — encrypted values injected as `${{ secrets.NAME }}`.
- **Environment** — a named deployment target with its own secrets, protection rules and approvals.
- **Concurrency** — cancels or queues overlapping runs of the same group.

## The pipeline

```
push / PR
   |
   +-- CI (ci.yml): all in parallel, no cluster
   |     python-tests        pytest
   |     python-lint         ruff (critical rules first, ratchet later)
   |     python-types        mypy (advisory until the 24 existing errors are fixed)
   |     python-security     bandit (fails on medium+ severity)
   |     java-build          mvn package for gateway-java, mcp-server
   |     frontend-build      npm ci && ng build
   |     frontend-types      tsc --noEmit
   |     css-lint            stylelint
   |     custom-lint         scripts/custom_lint.py (secrets, Dockerfile pins, ns, LICENSE)
   |     manifests           kubectl kustomize for dev, crc, prod, apm
   |     dependency-review   license allowlist + vulnerability check (PRs only)
   |
   +-- CodeQL (codeql.yml): SAST for python + javascript-typescript
   |                        (results in Security -> Code scanning)
   |
main only
   |
CD (cd-openshift.yml)
   build-images  matrix of 6 images -> ghcr.io
   deploy        [approval gate: environment "openshift"]
                 oc login -> kubectl apply -k -> set image -> rollout status
                 on failure: rollout undo
```

## One-time setup

1. **Secrets** (Settings -> Secrets and variables -> Actions):
   - `OPENSHIFT_SERVER` e.g. `https://api.rm2.thpm.p1.openshiftapps.com:6443`
   - `OPENSHIFT_TOKEN` from `oc whoami -t`

   Better: put them on the `openshift` **Environment** (Settings -> Environments)
   so only the deploy job can read them.
2. **Environment approval**: Settings -> Environments -> `openshift` ->
   Required reviewers. The deploy job now pauses for a person to approve.
3. **Branch protection**: `./scripts/setup-branch-protection.sh` (needs admin).
   It requires PRs, one review, green checks, resolved conversations, linear history.
4. **GHCR pull secret** (only if the image packages are private). OpenShift must
   authenticate to ghcr.io:
   ```bash
   oc -n acjoyner-dev create secret docker-registry ghcr-pull \
     --docker-server=ghcr.io --docker-username=<user> --docker-password=<PAT>
   oc -n acjoyner-dev patch serviceaccount default \
     -p '{"imagePullSecrets":[{"name":"ghcr-pull"}]}'
   ```
5. **Dependency graph** must be enabled for `dependency-review`
   (Settings -> Code security -> Dependency graph). It is currently disabled on this repo,
   so that job runs with `continue-on-error: true`. Once enabled, delete that line and add
   the check back to branch protection.

## Day-to-day

```bash
# watch the latest run
gh run list --limit 5
gh run watch

# re-run a failed job
gh run rerun <run-id>

# deploy a specific earlier build (rollback by tag)
gh workflow run "CD (OpenShift)" -f image_tag=<sha>

# manual kubectl rollback after a bad deploy
oc -n acjoyner-dev rollout undo deployment/gateway-python
```

## Reading a failure

1. Open the failed job, find the first red step (later errors are usually noise).
2. Reproduce locally with the same command (see `CONTRIBUTING.md`).
3. Fix, push to the same branch; the run reruns automatically.
4. If the deploy job failed, it already ran `rollout undo`; verify with
   `oc -n acjoyner-dev rollout status deployment/<name>`.

## Learning exercises (in growing difficulty)

1. Break a test on purpose (`assert False`), watch CI go red, fix it.
2. Add a rule to `scripts/custom_lint.py` (e.g. forbid `imagePullPolicy: Never` in base).
3. Ratchet ruff: change `select` in `pyproject.toml` to `["E", "F"]`, fix what appears.
4. Add ESLint (`ng add @angular-eslint/schematics`) and make it a required check.
5. Add `java-kotlin` to the CodeQL matrix once the Maven builds are green.
6. Add gitleaks for full-history secret scanning (expect hits in old commits; that is the lesson).
7. Add a `release.yml` that tags versions and publishes a changelog.
8. Run workflows locally with [`act`](https://github.com/nektos/act) before pushing.

## Open setup items (TODO)

Tracked here so they are not forgotten. Tick them off as they are done.

- [ ] **Dependency graph**: Settings -> Code security -> enable it, then delete
      `continue-on-error: true` from the dependency-review step in `ci.yml` and add
      "Dependency review" back to the required checks in `scripts/setup-branch-protection.sh`.
- [ ] **OpenShift environment**: create the `openshift` environment with required
      reviewers (Settings -> Environments).
- [ ] **Deploy secrets**: add `OPENSHIFT_SERVER` and `OPENSHIFT_TOKEN` as environment
      secrets on `openshift` (not repository-wide).
- [ ] **Enable CD**: set the repository variable `ENABLE_DEPLOY=true`
      (Settings -> Secrets and variables -> Actions -> Variables).
- [ ] **Private images** (only if the GHCR packages are private): create the
      `ghcr-pull` secret in the namespace and patch the default service account.
- [ ] **Merge the pipeline PR** after a review (solo: admin merge).
- [ ] **First deploy**: run the CD workflow once and confirm the rollouts + the
      summary in the Actions run page.
- [ ] **crc overlay**: `deploy/kubernetes/overlays/crc/` is untracked/local-only;
      commit it and add `crc` back to the CI matrix when it is ready.

