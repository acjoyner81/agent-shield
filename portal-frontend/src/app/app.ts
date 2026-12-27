import { Component, HostListener, computed, effect, inject, signal } from '@angular/core';
import { AsyncPipe } from '@angular/common';
import { NavigationEnd, NavigationStart, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter, map } from 'rxjs';
import { AuthService } from './core/services/auth.service';
import { AUTO_REFRESH_INTERVAL_MS, TelemetryService, serviceDisplayName } from './core/services/telemetry.service';
import { NotificationService } from './core/errors/error-state.service';
import { NotificationCenter } from './shared/notification-center/notification-center.component';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, AsyncPipe, NotificationCenter],
  templateUrl: './app.html',
  styleUrl: './app.css'
})
export class App {
  readonly auth = inject(AuthService);
  private readonly telemetry = inject(TelemetryService);
  readonly notifications = inject(NotificationService);
  readonly router = inject(Router);
  readonly notificationsOpen = signal(false);
  readonly profileMenuOpen = signal(false);
  readonly showShell = signal(true);
  readonly notificationItems = computed(() => {
    const items: Array<{ label: string; message: string }> = [];
    const session = this.notifications.sessionNotice();
    const budget = this.notifications.budgetBanner();
    const rateLimit = this.notifications.rateLimit();
    const toast = this.notifications.toast();
    const health = this.telemetry.health();
    if (session) items.push({ label: 'Session expired', message: session.message });
    if (budget) items.push({ label: 'Budget exhausted', message: budget.message });
    if (rateLimit) items.push({ label: 'Rate limited', message: rateLimit.message });
    if (toast) items.push({ label: this.notificationLabel(toast.kind), message: toast.message });
    if (this.notifications.isStale('health')) {
      items.push({ label: 'Health check out of date', message: 'The latest service health check could not be loaded.' });
    } else if (health?.overall === 'degraded') {
      for (const service of health.services.filter((entry) => entry.status === 'degraded')) {
        items.push({ label: `${serviceDisplayName(service.name)} needs attention`, message: service.detail ?? 'This service is degraded.' });
      }
    }
    return items;
  });
  private readonly healthPolling = effect((onCleanup) => {
    if (!this.auth.authenticated()) {
      return;
    }

    this.telemetry.fetchServiceHealth();
    const refreshHandle = setInterval(
      () => this.telemetry.fetchServiceHealth(),
      AUTO_REFRESH_INTERVAL_MS,
    );
    onCleanup(() => clearInterval(refreshHandle));
  });
  readonly pageTitle = this.router.events.pipe(filter((event) => event instanceof NavigationEnd), map((event) => this.titleFor((event as NavigationEnd).urlAfterRedirects)));

  constructor() {
    this.router.events
      .pipe(filter((event) => event instanceof NavigationStart), takeUntilDestroyed())
      .subscribe((event) => {
        const url = (event as NavigationStart).url;
        this.showShell.set(url !== '/' && url !== '');
      });
  }

  private titleFor(url: string): string {
    if (url.includes('guardrails')) {
      return 'Prompt tester';
    }
    return url.includes('logs')
      ? 'Observability'
      : url.includes('keys')
        ? 'API keys & access'
        : url.includes('pricing')
          ? 'Plans & billing'
          : url.includes('agent')
            ? 'Agent runtime'
            : url.includes('evaluations')
              ? 'Evaluations'
              : url.includes('models')
                ? 'Models & routing'
                : url.includes('assistant')
                  ? 'Documentation assistant'
                : url.includes('docs')
                  ? 'Help center'
                  : url.includes('admin')
                    ? 'Load test'
                    : 'Overview';
  }

  readonly healthLabel = computed(() => {
    if (this.notifications.isStale('health')) {
      return 'Health status out of date';
    }
    const overall = this.telemetry.health()?.overall;
    if (overall === undefined) {
      return 'Checking system health…';
    }
    return overall === 'healthy' ? 'All systems operational' : 'Degraded: one or more services need attention';
  });

  readonly healthStale = computed(() => this.notifications.isStale('health'));

  toggleNotifications(): void {
    this.notificationsOpen.update((open) => !open);
  }

  toggleProfileMenu(): void {
    this.profileMenuOpen.update((open) => !open);
  }

  closeProfileMenu(): void {
    this.profileMenuOpen.set(false);
  }

  @HostListener('document:keydown.escape')
  closeProfileMenuOnEscape(): void {
    this.closeProfileMenu();
  }

  signOut(): void {
    this.closeProfileMenu();
    this.auth.logout();
  }

  private notificationLabel(kind: string): string {
    switch (kind) {
      case 'guardrail_blocked': return 'Guardrail alert';
      case 'scope_denied': return 'Access denied';
      default: return 'Service alert';
    }
  }
}
