import type { Routes } from '@angular/router';

import { authGuard, requireBranchModule, requirePermission } from './core/auth/auth.guard';

export const routes: Routes = [
  {
    path: 'login',
    loadComponent: () => import('./features/auth/login.page').then((m) => m.LoginPage),
  },
  {
    path: 'home',
    canActivate: [authGuard],
    loadComponent: () => import('./home/home.page').then((m) => m.HomePage),
  },
  {
    path: 'branches',
    canActivate: [requirePermission('branches.manage')],
    loadComponent: () => import('./features/branches/branches.page').then((m) => m.BranchesPage),
  },
  {
    path: 'team',
    canActivate: [requirePermission('users.manage'), requireBranchModule('staff')],
    loadComponent: () => import('./features/staff/staff.page').then((m) => m.StaffPage),
  },
  {
    path: 'audit',
    canActivate: [requirePermission('audit.view'), requireBranchModule('audit')],
    loadComponent: () => import('./features/audit/audit.page').then((m) => m.AuditPage),
  },
  {
    path: 'catalog',
    canActivate: [requirePermission('catalog.manage'), requireBranchModule('catalog')],
    loadComponent: () => import('./features/catalog/catalog.page').then((m) => m.CatalogPage),
  },
  {
    path: 'sales',
    canActivate: [requirePermission('sales.create'), requireBranchModule('sales')],
    loadComponent: () => import('./features/sales/sales.page').then((m) => m.SalesPage),
  },
  {
    path: 'orders',
    canActivate: [requirePermission('orders.take'), requireBranchModule('orders')],
    loadComponent: () => import('./features/orders/orders.page').then((m) => m.OrdersPage),
  },
  {
    path: 'kitchen',
    canActivate: [requirePermission('kitchen.view'), requireBranchModule('kitchen')],
    data: { kitchenOnly: true },
    loadComponent: () => import('./features/orders/orders.page').then((m) => m.OrdersPage),
  },
  {
    path: 'inventory',
    canActivate: [requirePermission('inventory.view'), requireBranchModule('inventory')],
    loadComponent: () => import('./features/inventory/inventory.page').then((m) => m.InventoryPage),
  },
  {
    path: 'cash',
    canActivate: [requirePermission('cash.shift'), requireBranchModule('cash')],
    loadComponent: () => import('./features/cash/cash.page').then((m) => m.CashPage),
  },
  {
    path: 'reports',
    canActivate: [requirePermission('reports.view'), requireBranchModule('reports')],
    loadComponent: () => import('./features/reports/reports.page').then((m) => m.ReportsPage),
  },
  {
    path: 'purchases',
    canActivate: [requirePermission('purchases.manage'), requireBranchModule('purchases')],
    loadComponent: () => import('./features/purchases/purchases.page').then((m) => m.PurchasesPage),
  },
  {
    path: 'pin',
    canActivate: [authGuard],
    loadComponent: () => import('./features/security/pin.page').then((m) => m.PinPage),
  },
  {
    path: 'sales-history',
    canActivate: [requirePermission('reports.view'), requireBranchModule('sales-history')],
    loadComponent: () => import('./features/sales-history/sales-history.page').then((m) => m.SalesHistoryPage),
  },
  {
    path: '',
    redirectTo: 'home',
    pathMatch: 'full',
  },
];
