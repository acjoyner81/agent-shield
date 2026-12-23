import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { signal } from '@angular/core';
import { LandingComponent } from './landing.component';
import { AuthService } from '../../core/services/auth.service';

describe('LandingComponent', () => {
  const authMock = {
    user: signal<Record<string, unknown> | null>(null),
    login: jasmine.createSpy('login'),
    signup: jasmine.createSpy('signup'),
  };

  beforeEach(async () => {
    authMock.user.set(null);
    authMock.login.calls.reset();
    authMock.signup.calls.reset();

    await TestBed.configureTestingModule({
      imports: [LandingComponent],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: authMock },
      ],
    }).compileComponents();
  });

  it('renders the public entry point', () => {
    const fixture = TestBed.createComponent(LandingComponent);
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;

    expect(page.querySelector('.brand')?.textContent).toContain('AgentShield');
    expect(page.querySelector('h1')?.textContent).toContain('without losing control');
    expect(page.textContent).toContain('Create account');
    expect(
      Array.from(page.querySelectorAll('a[href="/pricing"]')).some((link) =>
        link.textContent?.includes('See plans'),
      ),
    ).toBeTrue();
  });

  it('starts sign in from the header', () => {
    const fixture = TestBed.createComponent(LandingComponent);
    fixture.detectChanges();

    const signIn = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button'),
    ).find((button) => button.textContent?.trim() === 'Sign in') as HTMLButtonElement;
    signIn.click();

    expect(authMock.login).toHaveBeenCalled();
  });

  it('starts signup from the hero', () => {
    const fixture = TestBed.createComponent(LandingComponent);
    fixture.detectChanges();

    const create = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button'),
    ).find((button) =>
      button.textContent?.includes('Create your workspace'),
    ) as HTMLButtonElement;
    create.click();

    expect(authMock.signup).toHaveBeenCalled();
  });

  it('sends an authenticated visitor to the dashboard', () => {
    const router = TestBed.inject(Router);
    const navigate = spyOn(router, 'navigateByUrl');
    authMock.user.set({ sub: 'auth0|abc123' });

    const fixture = TestBed.createComponent(LandingComponent);
    fixture.detectChanges();

    expect(navigate).toHaveBeenCalledWith('/dashboard');
  });
});
