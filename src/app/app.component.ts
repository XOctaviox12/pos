import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { IonApp, IonRouterOutlet } from '@ionic/angular';
import { filter } from 'rxjs';
import { AuthService } from './core/auth/auth.service';

@Component({
  selector: 'app-root',
  templateUrl: 'app.component.html',
  imports: [IonApp, IonRouterOutlet, RouterLink, RouterLinkActive],
})
export class AppComponent {
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly currentUrl = signal(this.router.url);

  readonly showWorkspace = computed(
    () => this.auth.isAuthenticated() && !this.currentUrl().split('?')[0].startsWith('/login'),
  );

  private readonly configurableModules = new Set([
    'catalog',
    'sales',
    'cash',
    'inventory',
    'purchases',
    'orders',
    'kitchen',
    'reports',
    'sales-history',
    'staff',
    'audit',
  ]);

  private readonly operationalLinks = [
    { key: 'sales', label: 'Punto de venta', icon: '▣', path: '/sales', permission: 'sales.create' },
    { key: 'orders', label: 'Comandas', icon: '▤', path: '/orders', permission: 'orders.take' },
    { key: 'kitchen', label: 'Cocina', icon: '◉', path: '/kitchen', permission: 'kitchen.view' },
    { key: 'catalog', label: 'Catálogo', icon: '▦', path: '/catalog', permission: 'catalog.manage' },
    { key: 'inventory', label: 'Inventario', icon: '◫', path: '/inventory', permission: 'inventory.view' },
    { key: 'purchases', label: 'Compras', icon: '⇧', path: '/purchases', permission: 'purchases.manage' },
    { key: 'cash', label: 'Caja', icon: '$', path: '/cash', permission: 'cash.shift' },
    { key: 'reports', label: 'Reportes', icon: '▥', path: '/reports', permission: 'reports.view' },
    { key: 'sales-history', label: 'Historial', icon: '◷', path: '/sales-history', permission: 'reports.view' },
  ];

  private readonly administrationLinks = [
    { key: 'branches', label: 'Sucursales', icon: '⌂', path: '/branches', permission: 'branches.manage' },
    { key: 'staff', label: 'Equipo y permisos', icon: '♙', path: '/team', permission: 'users.manage' },
    { key: 'audit', label: 'Bitácora', icon: '≋', path: '/audit', permission: 'audit.view' },
  ];

  readonly operationalItems = computed(() => {
    const branch = this.auth.activeBranch();
    if (!branch) return [];
    const hasModuleSetup = branch.modules.some((module) => this.configurableModules.has(module));
    return this.operationalLinks.filter(
      (item) => (!hasModuleSetup || branch.modules.includes(item.key)) && this.auth.can(item.permission, branch.id),
    );
  });

  readonly administrationItems = computed(() => {
    const branch = this.auth.activeBranch();
    return this.administrationLinks.filter((item) => {
      const hasModuleSetup = branch?.modules.some((module) => this.configurableModules.has(module)) ?? false;
      return (!hasModuleSetup || branch?.modules.includes(item.key)) && this.auth.can(item.permission, branch?.id);
    });
  });

  constructor() {
    this.router.events
      .pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((event) => this.currentUrl.set(event.urlAfterRedirects));
  }

  async logout(): Promise<void> {
    await this.auth.signOut();
    await this.router.navigateByUrl('/login', { replaceUrl: true });
  }
}
