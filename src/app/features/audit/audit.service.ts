import { Injectable, inject } from '@angular/core';

import { SUPABASE } from '../../core/auth/supabase.client';

export interface AuditEntry {
  id: string;
  organization_id: string;
  branch_id: string | null;
  branch_name: string | null;
  branch_timezone: string | null;
  actor_email: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  details: Record<string, unknown>;
  created_at: string;
}

export interface AuditFilters {
  branchId?: string;
  action?: string;
  actorEmail?: string;
  from?: string;
  to?: string;
}

@Injectable({ providedIn: 'root' })
export class AuditService {
  private readonly sb = inject(SUPABASE);

  async list(
    organizationId: string,
    before?: Pick<AuditEntry, 'created_at' | 'id'>,
    filters: AuditFilters = {},
  ): Promise<AuditEntry[]> {
    const args = {
      p_organization_id: organizationId,
      p_limit: 50,
      p_before_created_at: before?.created_at ?? null,
      p_before_id: before?.id ?? null,
      p_branch_id: filters.branchId || null,
      p_action: filters.action || null,
      p_actor_email: filters.actorEmail?.trim() || null,
      p_from: filters.from ?? null,
      p_to: filters.to ?? null,
    };
    let { data, error } = await this.sb.rpc('organization_audit_log_filtered', args);
    const hasFilters = Boolean(
      filters.branchId || filters.action || filters.actorEmail?.trim() || filters.from || filters.to,
    );
    if (error && !hasFilters && /PGRST202|Could not find the function/i.test(`${error.code} ${error.message}`)) {
      ({ data, error } = await this.sb.rpc('organization_audit_log', {
        p_organization_id: organizationId,
        p_limit: 50,
        p_before_created_at: before?.created_at ?? null,
        p_before_id: before?.id ?? null,
      }));
    }
    if (error) throw error;
    return (data ?? []) as AuditEntry[];
  }
}
