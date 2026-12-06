import { Injectable, computed, inject, signal } from '@angular/core';
import { Session } from '@supabase/supabase-js';
import { SUPABASE } from './supabase.client';

export type Role = 'owner' | 'admin' | 'manager' | 'cashier' | 'kitchen';

export interface Membership {
  id: string;
  organization_id: string;
  branch_id: string | null; // null = todas las sucursales
  role: Role;
}

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly sb = inject(SUPABASE);

  readonly session = signal<Session | null>(null);
  readonly memberships = signal<Membership[]>([]);
  private readonly rolePermissions = signal<Map<string, Set<string>>>(new Map());

  readonly user = computed(() => this.session()?.user ?? null);
  readonly isAuthenticated = computed(() => this.session() !== null);

  private initPromise: Promise<void> | null = null;

  /** Se llama una sola vez al arrancar; los guards esperan a que termine. */
  init(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.doInit();
    }
    return this.initPromise;
  }

  private async doInit(): Promise<void> {
    const { data } = await this.sb.auth.getSession();
    this.session.set(data.session);
    if (data.session) {
      await this.loadProfile(data.session.user.id);
    }

    // Importante: no hacer await de llamadas a Supabase dentro de este callback
    this.sb.auth.onAuthStateChange((event, session) => {
      this.session.set(session);
      if (event === 'SIGNED_IN' && session) {
        setTimeout(() => void this.loadProfile(session.user.id), 0);
      }
      if (event === 'SIGNED_OUT') {
        this.memberships.set([]);
        this.rolePermissions.set(new Map());
      }
    });
  }

  private async loadProfile(userId: string): Promise<void> {
    const [memberships, permissions] = await Promise.all([
      this.sb
        .from('memberships')
        .select('id, organization_id, branch_id, role')
        .eq('user_id', userId),
      this.sb.from('permissions').select('role, permission'),
    ]);

    this.memberships.set((memberships.data ?? []) as Membership[]);

    const map = new Map<string, Set<string>>();
    for (const row of permissions.data ?? []) {
      if (!map.has(row.role)) map.set(row.role, new Set());
      map.get(row.role)!.add(row.permission);
    }
    this.rolePermissions.set(map);
  }

  async signIn(email: string, password: string): Promise<string | null> {
    const { data, error } = await this.sb.auth.signInWithPassword({ email, password });
    if (error) return error.message;
    this.session.set(data.session);
    await this.loadProfile(data.user.id);
    return null;
  }

  async signOut(): Promise<void> {
    await this.sb.auth.signOut();
    this.session.set(null);
    this.memberships.set([]);
    this.rolePermissions.set(new Map());
  }

  /**
   * ¿Tiene el usuario este permiso? Si se pasa branchId, solo cuentan las
   * membresías de toda la organización o de esa sucursal.
   */
  can(permission: string, branchId?: string): boolean {
    const perms = this.rolePermissions();
    return this.memberships().some((m) => {
      const appliesToBranch =
        branchId === undefined || m.branch_id === null || m.branch_id === branchId;
      return appliesToBranch && (perms.get(m.role)?.has(permission) ?? false);
    });
  }
}