# Spec 0019: Prompt Tester for Guardrails

- **Status**: In Progress
- **Date**: 2026-11-03
- **Feature**: Prompt Tester for Guardrails (Feature 18)
- **Scope Reference**: `docs/scope/scope.md` (Slice 4)
- **Approach**: Tracer Bullet

---

## 1. Summary

Give operators a dedicated portal surface to test and exercise AgentShield's ingress guardrails (prompt injection scanner and PII redaction) end-to-end. The surface lets operators submit sample prompts or message histories, observe real-time gateway responses (including HTTP 400 rejection details when blocked), inspect redacted PII output, and view the corresponding telemetry audit event logged in Redis/Splunk.

---

## 2. Requirements

- **AC-1 (Input Interface)**: The portal provides a Prompt Tester interface at route `/guardrails` allowing operators to type a prompt or JSON message structure.
- **AC-2 (Guarded Execution)**: Submitting the prompt sends a request to the guarded chat completions endpoint (`/v1/chat/completions`) using the active tenant's credentials.
- **AC-3 (400 Rejection Handling)**: When a prompt injection pattern is detected (e.g. "ignore previous instructions"), the gateway returns `HTTP 400 Bad Request` with `detail: "Potential prompt injection detected in input."`.
- **AC-4 (On-Screen Diagnostics)**: The UI renders a distinct "Blocked by Guardrail" status banner displaying the HTTP 400 status, error message, and pattern rule matched.
- **AC-5 (PII Redaction Preview)**: For prompts containing sensitive PII (SSNs, credit card numbers, email addresses), the UI displays the sanitized version showing `[REDACTED_<TYPE>]` markers applied by the guardrail scanner.
- **AC-6 (Telemetry Trace Display)**: The page queries `/v1/telemetry/logs` to retrieve and display the corresponding telemetry event (`authz_failure` or `request.completed` with status 400) generated for the test execution.

---

## 3. Architecture & Decision

### 3.1 Portal Routing & Component
- Add route `/guardrails` in `portal-frontend/src/app/app.routes.ts` protected by `authGuard`.
- Implement `GuardrailsComponent` under `portal-frontend/src/app/features/guardrails/`.
- Layout sections:
  1. **Test Console**: Prompt text area, model selector, temperature control, and pre-seeded test payloads (e.g., "Benign Prompt", "Prompt Injection Test", "PII Exposure Test").
  2. **Evaluation Results**: Visual verdict badge (PASSED / BLOCKED / REDACTED), HTTP status code, response time, and detailed error / sanitized output.
  3. **Telemetry Audit Log**: Live preview card showing the JSON telemetry event generated for the request trace.

### 3.2 Gateway & Guardrail Surface Integration
- Leverages existing `/v1/chat/completions` endpoint and `config.guardrails.scanner` modules (`scan_prompt_injection`, `redact_pii`).
- Gateway surface context in error interceptor: Tagged with `SURFACE = 'guardrails'` to ensure errors route cleanly through the Spec 0013 notification/error system without false-positive full-page latches.

---

## 4. Build Plan

1. **Milestone 1 (Portal Component & Route)**:
   - Scaffold `GuardrailsComponent` and register `/guardrails` in `app.routes.ts` and sidebar navigation.
2. **Milestone 2 (Execution & Error Wiring)**:
   - Wire API requests to `/v1/chat/completions` with tenant auth headers.
   - Attach `SURFACE = 'guardrails'` error context to intercept HTTP 400 guardrail refusals cleanly.
3. **Milestone 3 (Verdict & PII Rendering)**:
   - Render Pass / Blocked / PII Redacted states with detailed message payload inspection.
4. **Milestone 4 (Telemetry Trace Linkage)**:
   - Fetch recent telemetry log matching `request_id` or tenant trace from `/v1/telemetry/logs` and render JSON trace view.
5. **Milestone 5 (Verification & Testing)**:
   - Write Angular component tests (`guardrails.component.spec.ts`) and backend integration test.

---

## 5. Consequences & Follow-up

- **Consequences**: Operators can validate guardrails configuration interactively directly within the admin portal without needing manual `curl` calls or external API tools.
- **Follow-up**: Future iterations can add custom guardrail policy creation (regex/keyword rules) directly from the portal interface.
