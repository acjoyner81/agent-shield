import { inject } from '@angular/core';
import { Auth0ClientService } from '@auth0/auth0-angular';
import { CanActivateFn } from '@angular/router';
import { from, map, mergeMap, of, catchError } from 'rxjs';
import { hasRedirectCallback } from './auth.guard';
import { SESSION_REDIRECT_LATCH_KEY } from '../errors/error-state.service';

const PERMISSIONS_CLAIM = 'https://api.agentshield.local/permissions';
const REQUIRED_PERMISSION = 'admin:load_test';

export const adminGuard: CanActivateFn = () => {
  const client = inject(Auth0ClientService);

  const signIn = () => {
    try {
      localStorage.removeItem(SESSION_REDIRECT_LATCH_KEY);
    } catch {
      // Storage being unavailable is not a reason to refuse the login flow.
    }
    void Promise.resolve(client.loginWithRedirect()).catch(() => undefined);
    return false;
  };

  return from(
    hasRedirectCallback()
      ? client.handleRedirectCallback().catch(() => undefined)
      : Promise.resolve(),
  ).pipe(
    mergeMap(() =>
      from(client.getTokenSilently()).pipe(
        mergeMap(() => from(client.getIdTokenClaims())),
        map((claims) => {
          const value = (claims as unknown as Record<string, unknown> | null | undefined)?.[PERMISSIONS_CLAIM];
          const permissions = Array.isArray(value) ? value.filter((p): p is string => typeof p === 'string') : [];
          return permissions.includes(REQUIRED_PERMISSION) ? true : signIn();
        }),
        catchError(() => of(signIn())),
      ),
    ),
    catchError(() => of(signIn())),
  );
};
