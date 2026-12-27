import { Injectable, signal } from '@angular/core';
import { HttpClient, HttpResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { map } from 'rxjs/operators';

export interface LoadTestRequestResult {
  index: number;
  status: number;
  latencyMs: number;
}

export interface LoadTestStats {
  count: number;
  ok: number;
  failed: number;
  avgMs: number;
  p50Ms: number;
  p99Ms: number;
}

@Injectable({ providedIn: 'root' })
export class AdminService {
  readonly running = signal(false);
  readonly results = signal<LoadTestRequestResult[]>([]);
  readonly stats = signal<LoadTestStats | null>(null);

  private readonly apiUrl = '/api/v1/chat/completions';

  constructor(private readonly http: HttpClient) {}

  async runLoadTest(requestCount: number, prompt: string): Promise<LoadTestStats> {
    this.running.set(true);
    this.results.set([]);
    this.stats.set(null);

    const results: LoadTestRequestResult[] = [];
    const responses = await Promise.allSettled(
      Array.from({ length: Math.max(0, requestCount) }, async (_value: unknown, index: number) => {
        const startedAt = performance.now();
        try {
          const response = await firstValueFrom(
            this.http
              .post<HttpResponse<unknown>>(this.apiUrl, { prompt }, { observe: 'response' })
              .pipe(map((r) => r)),
          );
          results.push({ index, status: response.status, latencyMs: performance.now() - startedAt });
        } catch {
          results.push({ index, status: 0, latencyMs: performance.now() - startedAt });
        }
      }),
    );

    const latencies = results.map((r) => r.latencyMs).sort((a, b) => a - b);
    const total = results.length;
    const sum = latencies.reduce((acc, value) => acc + value, 0);
    const pick = (fraction: number): number => {
      if (total === 0) {
        return 0;
      }
      const position = Math.min(total - 1, Math.max(0, Math.ceil(fraction * total) - 1));
      return latencies[position];
    };

    const stats: LoadTestStats = {
      count: total,
      ok: results.filter((r) => r.status >= 200 && r.status < 300).length,
      failed: results.filter((r) => !(r.status >= 200 && r.status < 300)).length,
      avgMs: total ? sum / total : 0,
      p50Ms: pick(0.5),
      p99Ms: pick(0.99),
    };

    this.results.set(results);
    this.stats.set(stats);
    this.running.set(false);
    return stats;
  }
}
