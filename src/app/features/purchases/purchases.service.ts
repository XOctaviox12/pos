import { Injectable, inject } from '@angular/core';

import { SUPABASE } from '../../core/auth/supabase.client';

export interface PurchaseProduct {
  product_id: string;
  name: string;
  unit: string;
  quantity_precision: number;
  on_hand_milli: number;
}
export interface PurchaseReceipt {
  id: string;
  supplier_name: string;
  total_cost_cents: number;
  received_at: string;
}
export interface Supplier {
  id: string;
  organization_id: string;
  name: string;
  tax_id: string;
  phone: string;
  email: string;
  notes: string;
}
export interface PurchaseOrderItem {
  product_id: string;
  product_name: string;
  sku: string;
  unit: string;
  quantity_precision: number;
  quantity_ordered_milli: number;
  quantity_received_milli: number;
  unit_cost_cents: number;
}
export interface PurchaseOrder {
  id: string;
  supplier_id: string;
  supplier_name: string;
  status: 'draft' | 'ordered' | 'partially_received' | 'received' | 'cancelled';
  note: string;
  expected_date: string | null;
  total_cost_cents: number;
  created_at: string;
}

@Injectable({ providedIn: 'root' })
export class PurchasesService {
  private readonly sb = inject(SUPABASE);
  supplierSchemaAvailable = true;
  orderSchemaAvailable = true;

  async suppliers(org: string): Promise<Supplier[]> {
    const { data, error } = await this.sb
      .from('suppliers')
      .select('id,organization_id,name,tax_id,phone,email,notes')
      .eq('organization_id', org)
      .eq('active', true)
      .is('deleted_at', null)
      .order('name');
    if (error) {
      if (/PGRST205|relation .*suppliers.* does not exist/i.test(`${error.code} ${error.message}`)) {
        this.supplierSchemaAvailable = false;
        return [];
      }
      throw error;
    }
    return (data ?? []) as Supplier[];
  }

  async saveSupplier(branch: string, supplier: Supplier): Promise<Supplier> {
    const { data, error } = await this.sb.rpc('save_supplier', {
      p_id: supplier.id,
      p_organization_id: supplier.organization_id,
      p_branch_id: branch,
      p_name: supplier.name,
      p_tax_id: supplier.tax_id,
      p_phone: supplier.phone,
      p_email: supplier.email,
      p_notes: supplier.notes,
    });
    if (error) throw error;
    return data as Supplier;
  }

  async deactivateSupplier(org: string, branch: string, id: string): Promise<void> {
    const { error } = await this.sb.rpc('deactivate_supplier', {
      p_id: id,
      p_organization_id: org,
      p_branch_id: branch,
    });
    if (error) throw error;
  }

  async products(org: string, branch: string): Promise<PurchaseProduct[]> {
    const { data, error } = await this.sb
      .from('inventory_balances')
      .select('product_id,name,unit,quantity_precision,on_hand_milli')
      .eq('organization_id', org)
      .eq('branch_id', branch)
      .order('name');
    if (error) throw error;
    return (data ?? []) as PurchaseProduct[];
  }
  async recent(org: string, branch: string): Promise<PurchaseReceipt[]> {
    const { data, error } = await this.sb
      .from('purchase_receipts')
      .select('id,supplier_name,total_cost_cents,received_at')
      .eq('organization_id', org)
      .eq('branch_id', branch)
      .order('received_at', { ascending: false })
      .limit(20);
    if (error) throw error;
    return (data ?? []) as PurchaseReceipt[];
  }
  async receive(
    receiptId: string,
    org: string,
    branch: string,
    supplier: string,
    note: string,
    lines: { product_id: string; quantity_milli: number; unit_cost_cents: number; movement_id: string }[],
  ): Promise<{ receipt_id: string; total_cost_cents: number }> {
    const { data, error } = await this.sb.rpc('receive_purchase', {
      p_receipt_id: receiptId,
      p_organization_id: org,
      p_branch_id: branch,
      p_supplier_name: supplier.trim(),
      p_note: note.trim(),
      p_items: lines,
    });
    if (error) throw error;
    return data as { receipt_id: string; total_cost_cents: number };
  }

  async orders(org: string, branch: string): Promise<PurchaseOrder[]> {
    try {
      const { data, error } = await this.sb
        .from('purchase_orders')
        .select('id,supplier_id,supplier_name,status,note,expected_date,total_cost_cents,created_at')
        .eq('organization_id', org)
        .eq('branch_id', branch)
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) throw error;
      this.orderSchemaAvailable = true;
      return (data ?? []) as PurchaseOrder[];
    } catch (error) {
      if (this.isMissingOrderSchema(error)) {
        this.orderSchemaAvailable = false;
        return [];
      }
      throw error;
    }
  }

  async orderItems(orderId: string): Promise<PurchaseOrderItem[]> {
    const { data, error } = await this.sb
      .from('purchase_order_items')
      .select(
        'product_id,product_name,sku,unit,quantity_precision,quantity_ordered_milli,quantity_received_milli,unit_cost_cents',
      )
      .eq('order_id', orderId)
      .order('created_at');
    if (error) throw error;
    return (data ?? []) as PurchaseOrderItem[];
  }

  async saveOrder(
    orderId: string,
    org: string,
    branch: string,
    supplierId: string,
    note: string,
    expectedDate: string | null,
    lines: { product_id: string; quantity_milli: number; unit_cost_cents: number }[],
  ): Promise<void> {
    const { error } = await this.sb.rpc('save_purchase_order', {
      p_order_id: orderId,
      p_organization_id: org,
      p_branch_id: branch,
      p_supplier_id: supplierId,
      p_note: note,
      p_expected_date: expectedDate,
      p_items: lines,
    });
    if (error) throw error;
  }

  async submitOrder(orderId: string, org: string, branch: string): Promise<void> {
    const { error } = await this.sb.rpc('submit_purchase_order', {
      p_order_id: orderId,
      p_organization_id: org,
      p_branch_id: branch,
    });
    if (error) throw error;
  }

  async receiveOrder(
    orderId: string,
    receiptId: string,
    org: string,
    branch: string,
    lines: { product_id: string; quantity_milli: number; unit_cost_cents: number; movement_id: string }[],
  ): Promise<void> {
    const { error } = await this.sb.rpc('receive_purchase_order', {
      p_order_id: orderId,
      p_receipt_id: receiptId,
      p_organization_id: org,
      p_branch_id: branch,
      p_items: lines,
    });
    if (error) throw error;
  }

  async cancelOrder(orderId: string, org: string, branch: string, reason: string): Promise<void> {
    const { error } = await this.sb.rpc('cancel_purchase_order', {
      p_order_id: orderId,
      p_organization_id: org,
      p_branch_id: branch,
      p_reason: reason,
    });
    if (error) throw error;
  }

  private isMissingOrderSchema(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const code = 'code' in error ? String(error.code) : '';
    const message = 'message' in error ? String(error.message) : '';
    return (
      ['42P01', '42703', 'PGRST205'].includes(code) && /purchase_orders|schema cache|relation|column/i.test(message)
    );
  }
}
