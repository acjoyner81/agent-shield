import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { AuthService as Auth0Service } from '@auth0/auth0-angular';
import { BehaviorSubject, of } from 'rxjs';
import { AuthService } from './auth.service';

const WORKSPACE_CLAIM = 'https://api.agentshield.local/workspace_name';

describe('AuthService', () => {
  let user$: BehaviorSubject<Record<string, unknown> | null>;
  let loginWithRedirect: jasmine.Spy;

  function setup(initialClaims: Record<string, unknown> | null = null): AuthService {
    user$ = new BehaviorSubject<Record<string, unknown> | null>(initialClaims);
    loginWithRedirect = jasmine.createSpy('loginWithRedirect');

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: Auth0Service,
          useValue: {
            user$: user$.asObservable(),
            isAuthenticated$: of(true),
            loginWithRedirect,
            logout: jasmine.createSpy('logout'),
          },
        },
      ],
    });

    return TestBed.inject(AuthService);
  }

  it('reads the workspace name from the namespaced claim', () => {
    const auth = setup({ [WORKSPACE_CLAIM]: 'Acme Support' });

    expect(auth.workspaceName()).toBe('Acme Support');
  });

  it('falls back to the product name when the claim is absent', () => {
    const auth = setup({ email: 'ada@example.com' });

    expect(auth.workspaceName()).toBe('AgentShield Enterprise');
  });

  it('starts signup with the Auth0 signup screen hint', () => {
    const auth = setup();

    auth.signup();

    expect(loginWithRedirect).toHaveBeenCalledWith({
      authorizationParams: { screen_hint: 'signup' },
    });
  });
});
