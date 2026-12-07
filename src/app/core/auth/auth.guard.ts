import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

const CONFIGURABLE_BRANCH_MODULES = new Set([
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

export const authGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.init();
  return auth.isAuthenticated() ? true : router.createUrlTree(['/login']);
};

export const requirePermission = (permission: string): CanActivateFn => {
  return async () => {
    const auth = inject(AuthService);
    const router = inject(Router);
    await auth.init();
    if (!auth.isAuthenticated()) return router.createUrlTree(['/login']);
    return auth.can(permission) ? true : router.createUrlTree(['/']);
  };
};

export const requireBranchModule = (module: string): CanActivateFn => {
  return async () => {
    const auth = inject(AuthService);
    const router = inject(Router);
    await auth.init();
    if (!auth.isAuthenticated()) return router.createUrlTree(['/login']);
    const branch = auth.activeBranch();
    if (!branch) return router.createUrlTree(['/home']);
    const hasExplicitModuleConfig = branch.modules.some((item) => CONFIGURABLE_BRANCH_MODULES.has(item));
    return !hasExplicitModuleConfig || branch.modules.includes(module) ? true : router.createUrlTree(['/home']);
  };
};
