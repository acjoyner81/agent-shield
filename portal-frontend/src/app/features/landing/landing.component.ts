import { Component, effect, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';

@Component({
  selector: 'app-landing',
  standalone: true,
  imports: [RouterLink],
  template: `
    <main class="landing">
      <header class="landing-nav">
        <div class="brand"><span class="brand-mark">A</span><span>AgentShield<small>ENTERPRISE</small></span></div>
        <nav aria-label="Account">
          <a routerLink="/pricing">Pricing</a>
          <button class="button button-secondary" type="button" (click)="auth.login()">Sign in</button>
          <button class="button button-primary" type="button" (click)="auth.signup()">Create account</button>
        </nav>
      </header>

      <section class="hero">
        <p class="eyebrow">AI gateway for small teams</p>
        <h1>Ship AI agents without losing control of cost or access.</h1>
        <p class="lede">One gateway for tenant identity, spend limits, secure tools, and telemetry. Start on free models, no card required.</p>
        <div class="hero-actions">
          <button class="button button-primary" type="button" (click)="auth.signup()">Create your workspace</button>
          <a class="button button-secondary" routerLink="/pricing">See plans</a>
        </div>
        <p class="fine-print">Email verification keeps the free tier honest.</p>
      </section>

      <section class="proof" aria-label="Free tier at a glance">
        <article><strong>20</strong><span>requests per minute on the free tier</span></article>
        <article><strong>$0</strong><span>paid spend until you choose a plan</span></article>
        <article><strong>10</strong><span>free models ready on day one</span></article>
      </section>
    </main>
  `,
  styles: [`
    :host { display: block; min-height: 100vh; background: var(--canvas); color: var(--ink); }
    .landing { max-width: 1120px; margin: 0 auto; padding: 32px 24px 72px; }
    .landing-nav { display: flex; align-items: center; justify-content: space-between; gap: 24px; flex-wrap: wrap; }
    .landing-nav nav { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
    .landing-nav a { color: var(--muted); text-decoration: none; font-weight: 600; }
    .landing-nav a:hover { color: var(--ink); }
    .hero { max-width: 760px; padding: 88px 0 56px; }
    .hero h1 { font-size: clamp(2.4rem, 5vw, 4rem); line-height: 1.05; margin: 12px 0 20px; letter-spacing: -0.03em; }
    .lede { font-size: 1.15rem; line-height: 1.6; color: var(--muted); max-width: 620px; }
    .hero-actions { display: flex; align-items: center; gap: 12px; margin-top: 32px; flex-wrap: wrap; }
    .hero-actions .button { text-decoration: none; display: inline-flex; align-items: center; }
    .fine-print { margin-top: 18px; color: var(--muted); font-size: 0.85rem; }
    .proof { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
    .proof article { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 24px; display: flex; flex-direction: column; gap: 6px; }
    .proof strong { font-size: 1.8rem; }
    .proof span { color: var(--muted); line-height: 1.4; }
    @media (max-width: 720px) {
      .proof { grid-template-columns: 1fr; }
      .hero { padding-top: 56px; }
    }
  `],
})
export class LandingComponent {
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  constructor() {
    effect(() => {
      if (this.auth.user()) {
        void this.router.navigateByUrl('/dashboard');
      }
    });
  }
}
