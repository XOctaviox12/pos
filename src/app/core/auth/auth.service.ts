import { Injectable, computed, inject, signal } from '@angular/core';
import type { Session } from '@supabase/supabase-js';

import { SUPABASE } from './supabase.client';

export type Role = 'owner' | 'admin' | 'manager' | 'cashier' | 'waiter' | 'kitchen';

export interface Membership {
  id: string;
  organization_id: string;
  branch_id: string | null; // null = todas las sucursales
  role: Role;
}

export interface Organization {
  id: string;
  name: string;
}

export interface Branch {
  id: string;
  organization_id: string;
  name: string;
  business_type: string;
  modules: string[];
  timezone: string;
}

interface CachedProfile {
  userId: string;
  savedAt: number;
  memberships: Membership[];
  organizations: Organization[];
  branches: Branch[];
  permissions: [string, string[]][];
}

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly sb = inject(SUPABASE);

  readonly session = signal<Session | null>(null);
  readonly memberships = signal<Membership[]>([]);
  readonly organizations = signal<Organization[]>([]);
  readonly branches = signal<Branch[]>([]);
  readonly activeOrganizationId = signal<string | null>(null);
  readonly activeBranchId = signal<string | null>(null);
  readonly usingOfflineProfile = signal(false);
  readonly activeOrganization = computed(
    () => this.organizations().find((org) => org.id === this.activeOrganizationId()) ?? null,
  );
  readonly activeBranch = computed(() => this.branches().find((branch) => branch.id === this.activeBranchId()) ?? null);
  readonly availableBranches = computed(() =>
    this.branches().filter((branch) => branch.organization_id === this.activeOrganizationId()),
  );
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
      try {
        await this.loadProfile(data.session.user.id);
      } catch {
        this.restoreOfflineProfile(data.session.user.id);
      }
    }

    // Importante: no hacer await de llamadas a Supabase dentro de este callback
    this.sb.auth.onAuthStateChange((event, session) => {
      const previousUserId = this.user()?.id;
      this.session.set(session);
      if (event === 'SIGNED_IN' && session) {
        setTimeout(
          () => void this.loadProfile(session.user.id).catch(() => this.restoreOfflineProfile(session.user.id)),
          0,
        );
      }
      if (event === 'SIGNED_OUT') {
        if (previousUserId) this.clearCachedProfile(previousUserId);
        this.memberships.set([]);
        this.organizations.set([]);
        this.branches.set([]);
        this.activeOrganizationId.set(null);
        this.activeBranchId.set(null);
        this.rolePermissions.set(new Map());
        this.usingOfflineProfile.set(false);
      }
    });
  }

  private async loadProfile(userId: string): Promise<void> {
    const [memberships, permissions] = await Promise.all([
      this.sb.from('memberships').select('id, organization_id, branch_id, role').eq('user_id', userId),
      this.sb.from('permissions').select('role, permission'),
    ]);
    if (memberships.error) throw memberships.error;
    if (permissions.error) throw permissions.error;

    const userMemberships = (memberships.data ?? []) as Membership[];
    this.memberships.set(userMemberships);

    const organizationIds = [...new Set(userMemberships.map((membership) => membership.organization_id))];
    const [organizations, branches] = organizationIds.length
      ? await Promise.all([
          this.sb.from('organizations').select('id, name').in('id', organizationIds),
          this.sb
            .from('branches')
            .select('id, organization_id, name, business_type, modules, timezone')
            .in('organization_id', organizationIds)
            .is('deleted_at', null)
            .order('name'),
        ])
      : [{ data: [] }, { data: [] }];
    if (organizations.error) throw organizations.error;
    if (branches.error) throw branches.error;

    this.organizations.set((organizations.data ?? []) as Organization[]);
    this.branches.set((branches.data ?? []) as Branch[]);
    this.restoreActiveContext(userId);

    const map = new Map<string, Set<string>>();
    for (const row of permissions.data ?? []) {
      if (!map.has(row.role)) map.set(row.role, new Set());
      map.get(row.role)!.add(row.permission);
    }
    this.rolePermissions.set(map);
    this.usingOfflineProfile.set(false);
    this.persistCachedProfile(userId, map);
  }

  async refreshProfile(): Promise<void> {
    const userId = this.user()?.id;
    if (userId) await this.loadProfile(userId);
  }

  async refreshBranches(): Promise<void> {
    const organizationIds = [...new Set(this.memberships().map((membership) => membership.organization_id))];
    if (organizationIds.length === 0) {
      this.branches.set([]);
      this.activeBranchId.set(null);
      return;
    }

    const { data } = await this.sb
      .from('branches')
      .select('id, organization_id, name, business_type, modules, timezone, settings')
      .in('organization_id', organizationIds)
      .is('deleted_at', null)
      .order('name');
    this.branches.set((data ?? []) as Branch[]);
    const activeOrganizationId = this.activeOrganizationId();
    const activeBranchStillAvailable = this.branches().some(
      (branch) => branch.id === this.activeBranchId() && branch.organization_id === activeOrganizationId,
    );
    if (!activeBranchStillAvailable) {
      this.activeBranchId.set(
        this.branches().find((branch) => branch.organization_id === activeOrganizationId)?.id ?? null,
      );
      this.persistActiveContext();
    }
  }

  async signIn(email: string, password: string): Promise<string | null> {
    const { data, error } = await this.sb.auth.signInWithPassword({ email, password });
    if (error) return error.message;
    this.session.set(data.session);
    await this.loadProfile(data.user.id);
    return null;
  }

  async signOut(): Promise<void> {
    const userId = this.user()?.id;
    if (userId) this.clearCachedProfile(userId);
    await this.sb.auth.signOut();
    this.session.set(null);
    this.memberships.set([]);
    this.organizations.set([]);
    this.branches.set([]);
    this.activeOrganizationId.set(null);
    this.activeBranchId.set(null);
    this.rolePermissions.set(new Map());
    this.usingOfflineProfile.set(false);
  }

  selectOrganization(organizationId: string): void {
    if (!this.organizations().some((organization) => organization.id === organizationId)) return;
    this.activeOrganizationId.set(organizationId);
    const currentBranch = this.activeBranchId();
    const branchIsInOrganization = this.branches().some(
      (branch) => branch.id === currentBranch && branch.organization_id === organizationId,
    );
    if (!branchIsInOrganization) {
      this.activeBranchId.set(this.branches().find((branch) => branch.organization_id === organizationId)?.id ?? null);
    }
    this.persistActiveContext();
  }

  selectBranch(branchId: string): void {
    const branch = this.branches().find((item) => item.id === branchId);
    if (!branch || branch.organization_id !== this.activeOrganizationId()) return;
    this.activeBranchId.set(branchId);
    this.persistActiveContext();
  }

  /**
   * ¿Tiene el usuario este permiso? Si se pasa branchId, solo cuentan las
   * membresías de toda la organización o de esa sucursal.
   */
  can(permission: string, branchId?: string): boolean {
    const perms = this.rolePermissions();
    const selectedBranchId = branchId ?? this.activeBranchId() ?? undefined;
    const selectedOrganizationId =
      branchId === undefined
        ? this.activeOrganizationId()
        : (this.branches().find((branch) => branch.id === branchId)?.organization_id ?? null);
    return this.memberships().some((m) => {
      const appliesToOrganization = selectedOrganizationId === null || m.organization_id === selectedOrganizationId;
      const appliesToBranch = selectedBranchId
        ? m.branch_id === null || m.branch_id === selectedBranchId
        : m.branch_id === null;
      return appliesToOrganization && appliesToBranch && (perms.get(m.role)?.has(permission) ?? false);
    });
  }

  private restoreActiveContext(userId: string): void {
    const stored = this.readStoredContext(userId);
    const organizationId = this.organizations().some((item) => item.id === stored?.organizationId)
      ? stored!.organizationId
      : (this.organizations()[0]?.id ?? null);
    this.activeOrganizationId.set(organizationId);

    const branchesInOrganization = this.branches().filter((branch) => branch.organization_id === organizationId);
    const branchId = branchesInOrganization.some((item) => item.id === stored?.branchId)
      ? stored!.branchId
      : (branchesInOrganization[0]?.id ?? null);
    this.activeBranchId.set(branchId);
    this.persistActiveContext();
  }

  private readStoredContext(userId: string): { organizationId: string; branchId: string | null } | null {
    try {
      const raw = localStorage.getItem(`pos.active-context.${userId}`);
      return raw ? (JSON.parse(raw) as { organizationId: string; branchId: string | null }) : null;
    } catch {
      return null;
    }
  }

  private persistActiveContext(): void {
    const userId = this.user()?.id;
    const organizationId = this.activeOrganizationId();
    if (!userId || !organizationId) return;
    try {
      localStorage.setItem(
        `pos.active-context.${userId}`,
        JSON.stringify({ organizationId, branchId: this.activeBranchId() }),
      );
    } catch {
      // La selección sigue funcionando en memoria si el almacenamiento está bloqueado.
    }
  }

  private persistCachedProfile(userId: string, permissions: Map<string, Set<string>>): void {
    const snapshot: CachedProfile = {
      userId,
      savedAt: Date.now(),
      memberships: this.memberships(),
      organizations: this.organizations(),
      branches: this.branches(),
      permissions: [...permissions].map(([role, values]) => [role, [...values]]),
    };
    try {
      localStorage.setItem(`pos.profile.${userId}`, JSON.stringify(snapshot));
    } catch {
      /* cache is optional */
    }
  }

  private restoreOfflineProfile(userId: string): void {
    try {
      const raw = localStorage.getItem(`pos.profile.${userId}`);
      if (!raw) return;
      const snapshot = JSON.parse(raw) as CachedProfile;
      if (snapshot.userId !== userId || Date.now() - snapshot.savedAt > 24 * 60 * 60 * 1000) {
        this.clearCachedProfile(userId);
        return;
      }
      this.memberships.set(snapshot.memberships);
      this.organizations.set(snapshot.organizations);
      this.branches.set(snapshot.branches);
      this.rolePermissions.set(
        new Map(snapshot.permissions.map(([role, permissions]) => [role, new Set(permissions)])),
      );
      this.restoreActiveContext(userId);
      this.usingOfflineProfile.set(true);
    } catch {
      this.clearCachedProfile(userId);
    }
  }

  private clearCachedProfile(userId: string): void {
    try {
      localStorage.removeItem(`pos.profile.${userId}`);
    } catch {
      /* best effort */
    }
  }
}
