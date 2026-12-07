import { Injectable, inject } from '@angular/core';

import { SUPABASE } from '../../core/auth/supabase.client';

export interface CashSession {
  id: string;
  organization_id: string;
  branch_id: string;
  opened_at: string;
  opening_cents: number;
  status: 'open' | 'closed';
  expected_cents: number | null;
  counted_cents: number | null;
  difference_cents: number | null;
  closed_at: string | null;
}

export interface CashMovement {
  id: string;
  movement_type: 'in' | 'out';
  amount_cents: number;
  note: string;
  created_at: string;
}

@Injectable({ providedIn: 'root' })
export class CashService {
  private readonly sb = inject(SUPABASE);
  private cacheKey(org: string, branch: string): string {
    return `pos.cash.open.${org}.${branch}`;
  }

  async active(org: string, branch: string): Promise<CashSession | null> {
    try {
      const { data, error } = await this.sb
        .from('cash_sessions')
        .select('*')
        .eq('organization_id', org)
        .eq('branch_id', branch)
        .eq('status', 'open')
        .maybeSingle();
      if (error) throw error;
      const session = data as CashSession | null;
      if (session) localStorage.setItem(this.cacheKey(org, branch), JSON.stringify(session));
      else localStorage.removeItem(this.cacheKey(org, branch));
      return session;
    } catch (error) {
      if (!navigator.onLine) {
        const raw = localStorage.getItem(this.cacheKey(org, branch));
        if (raw) return JSON.parse(raw) as CashSession;
      }
      throw error;
    }
  }

  cached(org: string, branch: string): CashSession | null {
    const raw = localStorage.getItem(this.cacheKey(org, branch));
    return raw ? (JSON.parse(raw) as CashSession) : null;
  }

  async open(org: string, branch: string, openingCents: number): Promise<CashSession> {
    const { data, error } = await this.sb.rpc('open_cash_session', {
      p_id: crypto.randomUUID(),
      p_organization_id: org,
      p_branch_id: branch,
      p_opening_cents: openingCents,
    });
    if (error) throw error;
    const session = data as CashSession;
    localStorage.setItem(this.cacheKey(org, branch), JSON.stringify(session));
    return session;
  }

  async movement(session: CashSession, type: 'in' | 'out', amountCents: number, note: string): Promise<void> {
    const { error } = await this.sb.rpc('record_cash_movement', {
      p_id: crypto.randomUUID(),
      p_session_id: session.id,
      p_organization_id: session.organization_id,
      p_branch_id: session.branch_id,
      p_movement_type: type,
      p_amount_cents: amountCents,
      p_note: note,
    });
    if (error) throw error;
  }

  async close(
    session: CashSession,
    countedCents: number,
  ): Promise<{ expected_cents: number; counted_cents: number; difference_cents: number }> {
    const { data, error } = await this.sb.rpc('close_cash_session', {
      p_session_id: session.id,
      p_organization_id: session.organization_id,
      p_branch_id: session.branch_id,
      p_counted_cents: countedCents,
    });
    if (error) throw error;
    localStorage.removeItem(this.cacheKey(session.organization_id, session.branch_id));
    return data as { expected_cents: number; counted_cents: number; difference_cents: number };
  }

  async movements(sessionId: string): Promise<CashMovement[]> {
    const { data, error } = await this.sb
      .from('cash_movements')
      .select('id,movement_type,amount_cents,note,created_at')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return (data ?? []) as CashMovement[];
  }

  async cashSalesCents(sessionId: string): Promise<number> {
    const { data: sales, error: salesError } = await this.sb
      .from('sales')
      .select('id')
      .eq('cash_session_id', sessionId);
    if (salesError) throw salesError;
    const ids = (sales ?? []).map((sale) => sale.id as string);
    if (!ids.length) return 0;
    const { data: payments, error } = await this.sb
      .from('sale_payments')
      .select('amount_cents')
      .in('sale_id', ids)
      .eq('method', 'cash');
    if (error) throw error;
    return (payments ?? []).reduce((sum, payment) => sum + Number(payment.amount_cents), 0);
  }
}
