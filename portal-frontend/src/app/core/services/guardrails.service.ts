import { Injectable, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

import { USER_ACTION } from '../errors/surface.context';
import { GatewayError } from '../errors/gateway-error';
import { classifyGatewayError } from '../errors/classify';

/** The shape `POST /v1/chat/completions` answers with on a served call. */
export interface GuardrailTestResult {
  source: string;
  cost_usd: number;
  tenant_id: string;
  model: string;
  response: {
    text: string;
    tokens_used: number;
  };
}

export type GuardrailVerdict = 'passed' | 'blocked' | 'redacted' | 'failed';

/**
 * Owns the prompt tester's execution state for one tenant.
 *
 * The call is a user action, so a refusal surfaces (Spec 0013): it goes through
 * the declared USER_ACTION surface, and the classified error lands here so the
 * component renders the verdict instead of inventing its own copy.
 */
@Injectable({ providedIn: 'root' })
export class GuardrailsService {
  readonly verdict = signal<GuardrailVerdict>('passed');
  readonly result = signal<GuardrailTestResult | null>(null);
  readonly error = signal<GatewayError | null>(null);
  readonly running = signal(false);

  private readonly apiUrl = '/api/v1/chat/completions';

  constructor(private readonly http: HttpClient) {}

  /** Submit a sample prompt through the guarded chat endpoint. */
  runTest(prompt: string, model?: string, temperature: number = 0.7): Observable<GuardrailTestResult> {
    this.running.set(true);
    this.error.set(null);
    this.result.set(null);
    const body: Record<string, unknown> = { prompt };
    if (model) {
      body['model'] = model;
    }
    if (temperature !== undefined) {
      body['temperature'] = temperature;
    }
    return this.http.post<GuardrailTestResult>(this.apiUrl, body, { context: USER_ACTION });
  }

  /** Fold a failed call into the verdict state. */
  resolveFailure(error: unknown): GatewayError | null {
    const classified: GatewayError | null =
      typeof error === 'object' && error !== null && 'kind' in error
        ? (error as GatewayError)
        : classifyGatewayError(error);
    this.error.set(classified);
    this.running.set(false);
    this.verdict.set(classified?.kind === 'guardrail_blocked' ? 'blocked' : 'failed');
    return classified;
  }

  /** Fold a served call into the verdict state. */
  resolveSuccess(result: GuardrailTestResult): void {
    this.result.set(result);
    this.running.set(false);
    this.verdict.set(result.response.text.includes('[REDACTED_') ? 'redacted' : 'passed');
  }
}
