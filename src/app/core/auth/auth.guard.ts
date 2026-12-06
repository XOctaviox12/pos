import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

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