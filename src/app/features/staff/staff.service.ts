import { Injectable, inject } from '@angular/core';

import type { Role } from '../../core/auth/auth.service';
import { SUPABASE } from '../../core/auth/supabase.client';

export interface StaffMember {
  membership_id: string;
  user_id: string;
  email: string | null;
  branch_id: string | null;
  role: Role;
  created_at: string;
}

@Injectable({ providedIn: 'root' })
export class StaffService {
  private readonly sb = inject(SUPABASE);

  async list(organizationId: string): Promise<StaffMember[]> {
    const { data, error } = await this.sb.rpc('organization_staff', {
      p_organization_id: organizationId,
    });
    if (error) throw error;
    return (data ?? []) as StaffMember[];
  }

  async save(
    organizationId: string,
    email: string,
    branchId: string | null,
    role: Role,
    membershipId: string | null,
  ): Promise<void> {
    const { error } = await this.sb.rpc('save_org_membership', {
      p_organization_id: organizationId,
      p_email: email.trim(),
      p_branch_id: branchId,
      p_role: role,
      p_membership_id: membershipId,
    });
    if (error) throw error;
  }

  async remove(organizationId: string, membershipId: string): Promise<void> {
    const { error } = await this.sb.rpc('remove_org_membership', {
      p_organization_id: organizationId,
      p_membership_id: membershipId,
    });
    if (error) throw error;
  }
}
