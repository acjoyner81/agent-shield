import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import { ModelsRoutingComponent } from './models-routing.component';
import { NotificationService } from '../../core/errors/error-state.service';

const CATALOG = [
  {
    model_id: 'ollama/llama3.2',
    display_name: 'Llama 3.2 3B (local)',
    provider_id: 'ollama',
    input_cost_per_1k: 0,
    output_cost_per_1k: 0,
  },
  {
    model_id: 'openrouter/meta-llama/llama-3.3-70b-instruct:free',
    display_name: 'Llama 3.3 70B (free tier)',
    provider_id: 'openrouter',
    input_cost_per_1k: 0,
    output_cost_per_1k: 0,
  },
];

describe('ModelsRoutingComponent', () => {
  let httpMock: HttpTestingController;
  let fixture: ComponentFixture<ModelsRoutingComponent>;
  let element: HTMLElement;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [ModelsRoutingComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    httpMock = TestBed.inject(HttpTestingController);

    fixture = TestBed.createComponent(ModelsRoutingComponent);
    fixture.detectChanges();
    element = fixture.nativeElement as HTMLElement;

    httpMock.expectOne('/api/v1/models').flush(CATALOG);
    httpMock.expectOne('/api/v1/models/default').flush({ default_model: 'ollama/llama3.2' });
    fixture.detectChanges();
  });

  afterEach(() => httpMock.verify());

  it('renders the free catalog and marks the active default', () => {
    const rows = [...element.querySelectorAll('.key-row')];
    expect(rows.length).toBe(CATALOG.length);
    expect(element.textContent).toContain('Llama 3.2 3B (local)');
    expect(element.textContent).toContain('$0.0000 / 1k tokens');

    const active = rows.find((row) => row.textContent?.includes('Active'));
    expect(active?.textContent).toContain('ollama/llama3.2');
  });

  it('updates the default when a model is selected', () => {
    const target = CATALOG[1].model_id;
    const button = [...element.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Set default'),
    ) as HTMLButtonElement;

    button.click();
    const request = httpMock.expectOne('/api/v1/models/default');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ model: target });
    request.flush({ status: 'success', default_model: target });
    fixture.detectChanges();

    expect(fixture.componentInstance.currentDefaultId()).toBe(target);
    expect(element.textContent).toContain('Default model updated.');
  });

  it('reports a failed catalog load instead of showing a stale list', () => {
    const notifications = TestBed.inject(NotificationService);
    const report = spyOn(notifications, 'report');
    const failing = TestBed.createComponent(ModelsRoutingComponent);
    failing.detectChanges();

    httpMock
      .expectOne('/api/v1/models')
      .flush({ detail: 'registry unavailable' }, { status: 503, statusText: 'Unavailable' });
    httpMock.expectOne('/api/v1/models/default').flush({ default_model: 'ollama/llama3.2' });

    expect(report).toHaveBeenCalled();
    expect(report.calls.mostRecent().args[0].message).toBe('registry unavailable');
  });
});
