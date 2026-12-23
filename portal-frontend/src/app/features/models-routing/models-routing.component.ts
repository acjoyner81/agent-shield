import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { NotificationService } from '../../core/errors/error-state.service';

interface Model {
  model_id: string;
  display_name: string;
  provider_id: string;
  input_cost_per_1k: number;
  output_cost_per_1k: number;
}

@Component({
  selector: 'app-models-routing',
  standalone: true,
  template: `
    <section class="page-head">
      <div>
        <p class="eyebrow">Platform / models & routing</p>
        <h1>Models & routing</h1>
        <p class="subhead">
          Every model offered here is free: a local Ollama model or a hosted free tier.
        </p>
      </div>
    </section>

    <section class="panel tenant-panel">
      <div class="panel-title">
        <div>
          <p class="eyebrow">Default model</p>
          <h2>{{ currentModel()?.display_name || currentDefaultId() || 'Not configured' }}</h2>
        </div>
      </div>
      <p class="small-note">Requests from this tenant that omit <code>model</code> route here.</p>
    </section>

    <section class="panel tenant-panel" style="margin-top:16px;">
      <div class="panel-title">
        <div>
          <p class="eyebrow">Available models</p>
          <h2>Free model registry</h2>
        </div>
      </div>

      @for (model of models(); track model.model_id) {
        <div class="key-row">
          <div>
            <strong>{{ model.display_name }}</strong>
            <small>
              {{ model.model_id }} &middot; {{ model.provider_id }} &middot;
              &#36;{{ model.input_cost_per_1k.toFixed(4) }} / 1k tokens
            </small>
          </div>
          <button
            class="button"
            [class.button-primary]="model.model_id === currentDefaultId()"
            [class.button-secondary]="model.model_id !== currentDefaultId()"
            [disabled]="model.model_id === currentDefaultId() || saving()"
            (click)="setDefault(model.model_id)"
          >
            {{ model.model_id === currentDefaultId() ? 'Active' : 'Set default' }}
          </button>
        </div>
      } @empty {
        <div class="key-row">
          <div>
            <strong>No models available</strong>
            <small>The free model registry is empty or could not be read.</small>
          </div>
        </div>
      }

      @if (notice()) {
        <p class="small-note" role="status">{{ notice() }}</p>
      }
    </section>
  `,
})
export class ModelsRoutingComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly notifications = inject(NotificationService);

  readonly models = signal<Model[]>([]);
  readonly currentDefaultId = signal<string | null>(null);
  readonly saving = signal(false);
  readonly notice = signal<string | null>(null);

  readonly currentModel = computed(
    () => this.models().find((m) => m.model_id === this.currentDefaultId()) ?? null,
  );

  ngOnInit(): void {
    this.loadModels();
    this.loadDefault();
  }

  loadModels(): void {
    this.http.get<Model[]>('/api/v1/models').subscribe({
      next: (data) => this.models.set(data),
      error: (err) =>
        this.notifications.report(
          {
            kind: 'unexpected',
            message: err.error?.detail ?? 'Failed to load the free model registry',
            status: err.status ?? 0,
            originalError: err,
          },
          'toast',
        ),
    });
  }

  loadDefault(): void {
    this.http.get<{ default_model: string }>('/api/v1/models/default').subscribe({
      next: (res) => this.currentDefaultId.set(res.default_model),
      error: (err) =>
        this.notifications.report(
          {
            kind: 'unexpected',
            message: err.error?.detail ?? 'Failed to load the current default model',
            status: err.status ?? 0,
            originalError: err,
          },
          'toast',
        ),
    });
  }

  setDefault(modelId: string): void {
    this.saving.set(true);
    this.notice.set(null);
    this.http.post('/api/v1/models/default', { model: modelId }).subscribe({
      next: () => {
        this.currentDefaultId.set(modelId);
        this.notice.set('Default model updated.');
      },
      error: (err) =>
        this.notifications.report(
          {
            kind: 'unexpected',
            message: err.error?.detail ?? 'Failed to set the default model',
            status: err.status ?? 0,
            originalError: err,
          },
          'toast',
        ),
      complete: () => this.saving.set(false),
    });
  }
}
