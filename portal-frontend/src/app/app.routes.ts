import { Routes } from '@angular/router';
import { authGuard } from './core/guards/auth.guard';
import { adminGuard } from './core/guards/admin.guard';

export const routes: Routes = [
	{ path: '', pathMatch: 'full', loadComponent: () => import('./features/landing/landing.component').then((m) => m.LandingComponent) },
	{ path: 'dashboard', canActivate: [authGuard], loadComponent: () => import('./features/dashboard/dashboard.component').then((m) => m.DashboardComponent) },
	{ path: 'docs', loadComponent: () => import('./features/docs/docs/docs').then((m) => m.Docs) },
	{ path: 'assistant', canActivate: [authGuard], loadComponent: () => import('./features/assistant/assistant.component').then((m) => m.AssistantComponent) },
	{ path: 'logs', canActivate: [authGuard], loadComponent: () => import('./features/logs/logs.component').then((m) => m.LogsComponent) },
	{ path: 'keys', canActivate: [authGuard], loadComponent: () => import('./features/keys/keys.component').then((m) => m.KeysComponent) },
	{ path: 'pricing', loadComponent: () => import('./features/pricing/pricing.component').then((m) => m.PricingComponent) },
	{ path: 'guardrails', canActivate: [authGuard], loadComponent: () => import('./features/guardrails/guardrails.component').then((m) => m.GuardrailsComponent) },
	{ path: 'agent', canActivate: [authGuard], loadComponent: () => import('./features/agent-runtime/agent-runtime.component').then((m) => m.AgentRuntimeComponent) },
	{ path: 'admin', canActivate: [authGuard, adminGuard], loadComponent: () => import('./features/admin/admin.component').then((m) => m.AdminComponent) },
	{ path: 'evaluations', canActivate: [authGuard], loadComponent: () => import('./features/evaluations/evaluations.component').then((m) => m.EvaluationsComponent) },
	{ path: 'models', canActivate: [authGuard], loadComponent: () => import('./features/models-routing/models-routing.component').then((m) => m.ModelsRoutingComponent) },
	{ path: '**', redirectTo: '' },
];
