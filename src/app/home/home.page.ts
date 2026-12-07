import { Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import {
  IonButton,
  IonCard,
  IonCardContent,
  IonCardHeader,
  IonCardTitle,
  IonContent,
  IonHeader,
  IonLabel,
  IonSelect,
  IonSelectOption,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';

import { AuthService } from '../core/auth/auth.service';

@Component({
  selector: 'app-home',
  templateUrl: 'home.page.html',
  styleUrl: 'home.page.scss',
  imports: [
    IonButton,
    IonCard,
    IonCardContent,
    IonCardHeader,
    IonCardTitle,
    IonContent,
    IonHeader,
    IonLabel,
    IonSelect,
    IonSelectOption,
    IonTitle,
    IonToolbar,
  ],
})
export class HomePage {
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  readonly businessTypeNames: Record<string, string> = {
    tienda: 'Tienda',
    taqueria: 'Taquería',
    panaderia: 'Panadería',
    pasteleria: 'Pastelería',
    ferreteria: 'Ferretería',
  };

  readonly moduleShortcuts = [
    {
      key: 'catalog',
      title: 'Catálogo',
      description: 'Productos, categorías y precios.',
      permission: 'catalog.manage',
      path: '/catalog',
      action: 'Abrir catálogo',
    },
    {
      key: 'sales',
      title: 'Punto de venta',
      description: 'Inicia una venta y registra sus pagos.',
      permission: 'sales.create',
      path: '/sales',
      action: 'Iniciar venta',
    },
    {
      key: 'cash',
      title: 'Caja',
      description: 'Turnos, movimientos y cortes de caja.',
      permission: 'cash.shift',
      path: '/cash',
      action: 'Abrir caja',
    },
    {
      key: 'inventory',
      title: 'Inventario',
      description: 'Existencias, compras y traspasos.',
      permission: 'inventory.view',
      path: '/inventory',
      action: 'Administrar inventario',
    },
    {
      key: 'purchases',
      title: 'Compras',
      description: 'Proveedores, órdenes y recepciones.',
      permission: 'purchases.manage',
      path: '/purchases',
      action: 'Administrar compras',
    },
    {
      key: 'orders',
      title: 'Comandas y pedidos',
      description: 'Mesas, pedidos para llevar y entregas.',
      permission: 'orders.take',
      path: '/orders',
      action: 'Abrir comandas',
    },
    {
      key: 'kitchen',
      title: 'Cocina',
      description: 'Consulta y actualiza la cola de preparación.',
      permission: 'kitchen.view',
      path: '/kitchen',
      action: 'Abrir cocina',
    },
    {
      key: 'reports',
      title: 'Reportes',
      description: 'Ingresos, costos y rendimiento.',
      permission: 'reports.view',
      path: '/reports',
      action: 'Ver reportes',
    },
    {
      key: 'sales-history',
      title: 'Historial de ventas',
      description: 'Recibos, cancelaciones y devoluciones.',
      permission: 'reports.view',
      path: '/sales-history',
      action: 'Consultar ventas',
    },
    {
      key: 'staff',
      title: 'Equipo',
      description: 'Personal y accesos al negocio.',
      permission: 'users.manage',
      path: '/team',
      action: 'Administrar equipo',
    },
    {
      key: 'audit',
      title: 'Bitácora',
      description: 'Cambios realizados en el negocio.',
      permission: 'audit.view',
      path: '/audit',
      action: 'Ver bitácora',
    },
  ] as const;

  selectOrganization(event: CustomEvent<{ value: string }>): void {
    this.auth.selectOrganization(event.detail.value);
  }

  selectBranch(event: CustomEvent<{ value: string }>): void {
    this.auth.selectBranch(event.detail.value);
  }

  visibleModuleShortcuts() {
    const branch = this.auth.activeBranch();
    if (!branch) return [];
    const hasExplicitModuleConfig = branch.modules.some((key) => this.moduleShortcuts.some((item) => item.key === key));
    return this.moduleShortcuts.filter(
      (item) =>
        (!hasExplicitModuleConfig || branch.modules.includes(item.key)) && this.auth.can(item.permission, branch.id),
    );
  }

  async openModule(module: string): Promise<void> {
    const shortcut = this.moduleShortcuts.find((item) => item.key === module);
    const branch = this.auth.activeBranch();
    const hasExplicitModuleConfig = branch?.modules.some((key) =>
      this.moduleShortcuts.some((item) => item.key === key),
    );
    if (
      !shortcut ||
      !branch ||
      (hasExplicitModuleConfig && !branch.modules.includes(module)) ||
      !this.auth.can(shortcut.permission, branch.id)
    )
      return;
    await this.router.navigateByUrl(shortcut.path);
  }

  async logout(): Promise<void> {
    await this.auth.signOut();
    await this.router.navigateByUrl('/login', { replaceUrl: true });
  }

  async manageBranches(): Promise<void> {
    await this.router.navigateByUrl('/branches');
  }

  async managePin(): Promise<void> {
    await this.router.navigateByUrl('/pin');
  }
}
