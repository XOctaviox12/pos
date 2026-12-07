import { Injectable, inject } from '@angular/core';

import { SUPABASE } from '../../core/auth/supabase.client';

export interface HistoryItem {
  id: string;
  product_id: string;
  product_name: string;
  sku: string;
  unit: string;
  quantity_milli: number;
  total_cents: number;
}
export interface ReturnableSaleItem extends HistoryItem {
  quantity_precision: number;
  returned_quantity_milli: number;
  remaining_quantity_milli: number;
}
export interface HistoryReturn {
  id: string;
  reason: string;
  total_cents: number;
  created_at: string;
  items: { product_name: string; quantity_milli: number; amount_cents: number }[];
  payments: {
    method: 'cash' | 'card' | 'transfer';
    amount_cents: number;
    external_status: 'not_applicable' | 'pending' | 'confirmed';
    external_reference: string;
  }[];
}
export interface HistoryPayment {
  method: string;
  amount_cents: number;
  received_cents: number;
  change_cents: number;
}
export interface HistorySale {
  id: string;
  created_at: string;
  total_cents: number;
  subtotal_cents: number;
  tax_cents: number;
  status: string;
  items: HistoryItem[];
  payments: HistoryPayment[];
  returns: HistoryReturn[];
}

@Injectable({ providedIn: 'root' })
export class SalesHistoryService {
  private readonly sb = inject(SUPABASE);
  returnSchemaAvailable = true;

  async returnableItems(org: string, saleId: string): Promise<ReturnableSaleItem[]> {
    const { data, error } = await this.sb
      .from('sale_items')
      .select('id,product_id,product_name,sku,unit,quantity_milli,total_cents,tax_cents,quantity_precision')
      .eq('organization_id', org)
      .eq('sale_id', saleId)
      .order('id');
    if (error) throw error;
    const items = data ?? [];
    const { data: returned, error: returnedError } = await this.sb
      .from('sale_return_items')
      .select('sale_item_id,quantity_milli')
      .eq('organization_id', org)
      .eq('sale_id', saleId);
    if (returnedError) throw returnedError;
    const quantities = new Map<string, number>();
    for (const row of returned ?? [])
      quantities.set(row.sale_item_id, (quantities.get(row.sale_item_id) ?? 0) + Number(row.quantity_milli));
    return items.map((item) => {
      const returned_quantity_milli = quantities.get(item.id) ?? 0;
      return {
        ...item,
        quantity_milli: Number(item.quantity_milli),
        total_cents: Number(item.total_cents),
        tax_cents: Number(item.tax_cents),
        quantity_precision: Number(item.quantity_precision),
        returned_quantity_milli,
        remaining_quantity_milli: Number(item.quantity_milli) - returned_quantity_milli,
      };
    }) as ReturnableSaleItem[];
  }

  async returnItems(
    org: string,
    branch: string,
    saleId: string,
    returnId: string,
    reason: string,
    items: { sale_item_id: string; quantity_milli: number }[],
  ): Promise<{ amount_cents: number; cash_refund_cents: number; external_pending_cents: number }> {
    const { data, error } = await this.sb.rpc('return_sale_items', {
      p_return_id: returnId,
      p_sale_id: saleId,
      p_organization_id: org,
      p_branch_id: branch,
      p_reason: reason.trim(),
      p_items: items,
    });
    if (error) throw error;
    return data as { amount_cents: number; cash_refund_cents: number; external_pending_cents: number };
  }

  async confirmExternalRefund(
    org: string,
    branch: string,
    returnId: string,
    method: 'card' | 'transfer',
    reference: string,
  ): Promise<void> {
    const { error } = await this.sb.rpc('confirm_external_sale_refund', {
      p_return_id: returnId,
      p_organization_id: org,
      p_branch_id: branch,
      p_method: method,
      p_reference: reference,
    });
    if (error) throw error;
  }

  async voidSale(org: string, branch: string, saleId: string, reason: string): Promise<void> {
    const { error } = await this.sb.rpc('void_sale', {
      p_sale_id: saleId,
      p_organization_id: org,
      p_branch_id: branch,
      p_reason: reason,
    });
    if (error) throw error;
  }

  async list(org: string, branch: string, from: string, to: string): Promise<HistorySale[]> {
    const { data, error } = await this.sb
      .from('sales')
      .select('id,created_at,total_cents,subtotal_cents,tax_cents,status')
      .eq('organization_id', org)
      .eq('branch_id', branch)
      .gte('created_at', from)
      .lt('created_at', to)
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw error;
    const sales = (data ?? []) as Omit<HistorySale, 'items' | 'payments'>[];
    const result: HistorySale[] = [];
    for (let offset = 0; offset < sales.length; offset += 100) {
      const batch = sales.slice(offset, offset + 100);
      const ids = batch.map((sale) => sale.id);
      const [items, payments] = await Promise.all([
        this.sb
          .from('sale_items')
          .select('sale_id,id,product_id,product_name,sku,unit,quantity_milli,total_cents')
          .in('sale_id', ids),
        this.sb
          .from('sale_payments')
          .select('sale_id,method,amount_cents,received_cents,change_cents')
          .in('sale_id', ids),
      ]);
      if (items.error) throw items.error;
      if (payments.error) throw payments.error;
      let returnsBySale = new Map<string, HistoryReturn[]>();
      try {
        const { data: returns, error: returnsError } = await this.sb
          .from('sale_returns')
          .select('id,sale_id,reason,total_cents,created_at')
          .eq('organization_id', org)
          .in('sale_id', ids)
          .order('created_at', { ascending: false });
        if (returnsError) throw returnsError;
        const returnRows = returns ?? [];
        const returnIds = returnRows.map((row) => row.id);
        const [returnItems, returnPayments] = returnIds.length
          ? await Promise.all([
              this.sb
                .from('sale_return_items')
                .select('return_id,product_name,quantity_milli,amount_cents')
                .in('return_id', returnIds),
              this.sb
                .from('sale_return_payments')
                .select('return_id,method,amount_cents,external_status,external_reference')
                .in('return_id', returnIds),
            ])
          : [
              { data: [], error: null },
              { data: [], error: null },
            ];
        if (returnItems.error) throw returnItems.error;
        if (returnPayments.error) throw returnPayments.error;
        returnsBySale = new Map<string, HistoryReturn[]>();
        for (const row of returnRows) {
          const list = returnsBySale.get(row.sale_id) ?? [];
          list.push({
            ...row,
            total_cents: Number(row.total_cents),
            items: (returnItems.data ?? [])
              .filter((item) => item.return_id === row.id)
              .map((item) => ({
                product_name: item.product_name,
                quantity_milli: Number(item.quantity_milli),
                amount_cents: Number(item.amount_cents),
              })),
            payments: (returnPayments.data ?? [])
              .filter((payment) => payment.return_id === row.id)
              .map((payment) => ({
                method: payment.method as 'cash' | 'card' | 'transfer',
                amount_cents: Number(payment.amount_cents),
                external_status: payment.external_status as 'not_applicable' | 'pending' | 'confirmed',
                external_reference: payment.external_reference,
              })),
          });
          returnsBySale.set(row.sale_id, list);
        }
        this.returnSchemaAvailable = true;
      } catch (returnError) {
        if (this.isMissingReturnSchema(returnError)) {
          this.returnSchemaAvailable = false;
          returnsBySale = new Map();
        } else throw returnError;
      }
      result.push(
        ...batch.map((sale) => ({
          ...sale,
          items: (items.data ?? [])
            .filter((item) => item.sale_id === sale.id)
            .map(({ sale_id: _saleId, ...item }) => ({
              ...item,
              quantity_milli: Number(item.quantity_milli),
              total_cents: Number(item.total_cents),
            })) as HistoryItem[],
          payments: (payments.data ?? [])
            .filter((payment) => payment.sale_id === sale.id)
            .map(({ sale_id: _saleId, ...payment }) => payment) as HistoryPayment[],
          returns: returnsBySale.get(sale.id) ?? [],
        })),
      );
    }
    return result;
  }

  private isMissingReturnSchema(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const code = 'code' in error ? String(error.code) : '';
    const message = 'message' in error ? String(error.message) : '';
    return ['42P01', 'PGRST205'].includes(code) && /sale_return|schema cache|relation/i.test(message);
  }
}
