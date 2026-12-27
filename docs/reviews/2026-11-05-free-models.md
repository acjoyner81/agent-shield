# /check review

- Date: 2026-11-05
- Branch: free-models
- Base: main at 2fece7f1
- Author model: flint, confirmed by the engineer
- Reviewer: flint, inline fallback
- Scope: branch diff against main, plus uncommitted and untracked changes

## Verdict

## /check review prompt-tester-for-guardrails · Approve with nits

Blockers (0) · fix before merge:
- none

Major (0) · fix before merge:
- none

5 minor/nits · strengths: the guarded path redacts before the effective prompt is derived, and the verdict surface consumes the typed error cleanly · reviewed by flint over the branch diff. Full findings in docs/reviews/2026-11-05-free-models.md.

## Findings

### Minor

1. Spec gap on the blocked banner. The spec asks the blocked banner to show the pattern rule that matched. The portal error type has no pattern field, and the gateway detail is a generic line. The banner shows status and message. Pattern detail is not rendered. Files: portal-frontend/src/app/features/guardrails/guardrails.component.ts, portal-frontend/src/app/core/errors/gateway-error.ts.

2. Declared user action surface not honored. The prompt tester declares USER_ACTION, which means banner. The notification router sends guardrail_blocked to toast no matter the policy. File: portal-frontend/src/app/core/errors/error-state.service.ts.

3. Verdict mark collision. Passed and blocked share the same mark. File: portal-frontend/src/app/features/guardrails/guardrails.component.ts.

4. Verdict not reset while a run is in flight. The service starts on the last verdict. File: portal-frontend/src/app/core/services/guardrails.service.ts.

5. Prior result not cleared when a new run starts. File: portal-frontend/src/app/features/guardrails/guardrails.component.ts.

### Nits

- Temperature input can read NaN when cleared. File: portal-frontend/src/app/features/guardrails/guardrails.component.ts.
- Payload button does not clear the error or the result. File: portal-frontend/src/app/features/guardrails/guardrails.component.ts.
- Redaction loop keeps an unused change flag. File: gateway/main.py.
- Redaction covers user messages only. File: gateway/main.py.

### Strengths

- The guarded path redacts before the effective prompt is derived, so cache and audit keys stay clean. File: gateway/main.py.
- The verdict surface consumes the typed error once, cleanly. File: portal-frontend/src/app/core/services/guardrails.service.ts.
- The gateway emit now has one owner, the middleware. File: gateway/middleware.py.

## Closing

Scope: no scope row matched prompt tester for guardrails, so no Review it box was ticked. The feature 18 row has Design, Build, Verify, Test boxes and no Review it box.
