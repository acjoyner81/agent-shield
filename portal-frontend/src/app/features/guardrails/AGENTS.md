# Guardrails Feature Area

This area holds the portal Prompt Tester for Guardrails. It covers the test console, the verdict surface, and the audit panel. It also points at the gateway guardrail path the tester drives.

## Local pointers

- Component: `portal-frontend/src/app/features/guardrails/guardrails.component.ts`
- Service: `portal-frontend/src/app/core/services/guardrails.service.ts`
- Gateway guardrail path: `gateway/main.py`, process_llm_request
- Guardrail scanner: `config/guardrails/scanner.py`

## Governing spec

- Spec 0019: Prompt Tester for Guardrails, `docs/specs/0019-prompt-tester-guardrails.md`

## Conventions

- The prompt tester posts to `/api/v1/chat/completions` with the `USER_ACTION` surface context.
- The gateway redacts PII before it derives the effective prompt, so cache and audit keys use redacted text.
- A blocked call returns HTTP 400, and the portal renders the verdict from the typed gateway error.

_Drafted by /sync from the introducing change, worth a quick human pass._
