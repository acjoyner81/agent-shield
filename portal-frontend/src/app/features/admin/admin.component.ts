import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';

import { AdminService, LoadTestStats } from '../../core/services/admin.service';

@Component({
  selector: 'app-admin',
  standalone: true,
  imports: [CommonModule],
  template: `
    <section class="page-head">
      <div>
        <p class="eyebrow">Operations</p>
        <h1>Load Test</h1>
        <p class="subhead">Hammer the gateway with a configurable number of requests and read latency stats.</p>
      </div>
    </section>

    <section class="panel tenant-panel">
      <div class="panel-title">
        <div>
          <p class="eyebrow">Load test</p>
          <h2>Load test console</h2>
        </div>
      </div>

      <div style="padding: 0 22px 22px;">
        <label style="display: block; margin-bottom: 6px; color: #607681; font-size: 12px;">
          Requests
          <input
            type="number"
            min="1"
            max="100000"
            step="1"
            style="width: 140px; margin-left: 8px;"
            [value]="count()"
            (input)="onCountInput($event)"
          />
        </label>
        <label style="display: block; margin-bottom: 14px; color: #607681; font-size: 12px;">
          Prompt
          <textarea
            rows="3"
            style="width: 100%; box-sizing: border-box; margin-top: 6px;"
            [value]="prompt()"
            (input)="onPromptInput($event)"
          ></textarea>
        </label>
        <button class="button button-primary" type="button" (click)="run()" [disabled]="admin.running()">
          {{ admin.running() ? 'Testing...' : 'Run load test' }}
        </button>
      </div>
    </section>

    <section class="panel tenant-panel">
      <div class="panel-title">
        <div>
          <p class="eyebrow">Results</p>
          <h2>Latency</h2>
        </div>
      </div>
      @if (stats(); as stats) {
        <p class="small-note" style="margin: 0 0 12px;">
          {{ stats.count }} requests · {{ stats.ok }} ok · {{ stats.failed }} failed · avg {{ stats.avgMs | number: '1.0-0' }}ms · p50 {{ stats.p50Ms | number: '1.0-0' }}ms · p99 {{ stats.p99Ms | number: '1.0-0' }}ms
        </p>
      } @else {
        <p class="small-note" style="margin: 0;">Run a load test to read latency stats.</p>
      }
    </section>
  `,
})
export class AdminComponent implements OnInit {
  readonly admin = inject(AdminService);

  readonly count = signal(10000);
  readonly prompt = signal('Summarize the refund policy for ticket 4471.');

  readonly stats = computed<LoadTestStats | null>(() => this.admin.stats());

  ngOnInit(): void {}

  onCountInput(event: Event): void {
    this.count.set(Number((event.target as HTMLInputElement).value));
  }

  onPromptInput(event: Event): void {
    this.prompt.set((event.target as HTMLTextAreaElement).value);
  }

  async run(): Promise<void> {
    if (this.admin.running()) {
      return;
    }
    await this.admin.runLoadTest(this.count(), this.prompt());
  }
}
