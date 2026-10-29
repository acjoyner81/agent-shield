import { Injectable, computed, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { toSignal } from '@angular/core/rxjs-interop';
import { AuthService as Auth0Service } from '@auth0/auth0-angular';
import { Observable } from 'rxjs';

const WORKSPACE_CLAIM = 'https://api.agentshield.local/workspace_name';
const DEFAULT_WORKSPACE = 'AgentShield Enterprise';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly auth0 = inject(Auth0Service);
  private readonly http = inject(HttpClient);
  readonly user = toSignal(this.auth0.user$);
  readonly authenticated = toSignal(this.auth0.isAuthenticated$, { initialValue: false });
  readonly userName = computed(() => this.user()?.name || this.user()?.nickname || this.user()?.email || 'Anthony Joyner');
  readonly workspaceName = computed(() => {
    const claims = this.user() as Record<string, unknown> | null | undefined;
    const value = claims?.[WORKSPACE_CLAIM];
    return typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_WORKSPACE;
  });

  login(): void { void this.auth0.loginWithRedirect(); }

  signup(): void {
    void this.auth0.loginWithRedirect({
      authorizationParams: { screen_hint: 'signup' },
    });
  }

  logout(): void { void this.auth0.logout({ logoutParams: { returnTo: window.location.origin } }); }

  testPythonGateway(): Observable<unknown> {
    return this.http.get('/api/python/api/v1/protected');
  }

  testJavaGateway(): Observable<unknown> {
    return this.http.get('/api/java/actuator/health');
  }
}
