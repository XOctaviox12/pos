import { Injectable, inject } from '@angular/core';

import { SUPABASE } from '../../core/auth/supabase.client';

export type OrderType = 'dine_in' | 'takeout' | 'delivery';
export type OrderStatus = 'submitted' | 'preparing' | 'ready' | 'served' | 'cancelled' | 'paid';

export interface OrderProduct {
  id: string;
  name: string;
  sku: string;
  unit: string;
  quantity_precision: number;
  price_cents: number;
  product_updated_at: string;
  price_updated_at: string;
  tax_id: string | null;
  tax_rate_basis_points: number;
  tax_included_in_price: boolean;
  tax_updated_at: string | null;
  tax_link_updated_at: string | null;
}

export interface OrderLine {
  id: string;
  product_id: string;
  product_name: string;
  sku: string;
  unit: string;
  quantity_precision: number;
  quantity_milli: number;
  unit_price_cents: number;
  note: string;
  product_updated_at: string;
  price_updated_at: string;
  tax_id: string | null;
  tax_rate_basis_points: number;
  tax_included_in_price: boolean;
  tax_updated_at: string | null;
  tax_link_updated_at: string | null;
}

export interface BranchOrder {
  id: string;
  organization_id: string;
  branch_id: string;
  order_type: OrderType;
  table_label: string;
  customer_name: string;
  notes: string;
  status: OrderStatus;
  created_by: string;
  created_at: string;
  cancel_reason: string;
  checkout_sale_id: string;
  sale_id: string | null;
  payment_status: 'unpaid' | 'paid' | 'refunded';
  paid_at: string | null;
  revision: number;
  items: OrderLine[];
}

export interface OrderSaleReceipt {
  sale_id: string;
  order_id: string;
  total_cents: number;
  tax_cents: number;
  change_cents: number;
  payment_status: 'paid';
  replayed: boolean;
  payments?: { method: 'cash' | 'card' | 'transfer'; amount_cents: number }[];
}

export interface OrderSplitPayment {
  method: 'cash' | 'card' | 'transfer';
  amount_cents: number;
}

export interface OrderEvent {
  id: string;
  event_type: string;
  actor_id: string;
  from_status: string | null;
  to_status: string;
  details: Record<string, unknown>;
  created_at: string;
}

@Injectable({ providedIn: 'root' })
export class OrdersService {
  private readonly sb = inject(SUPABASE);

  async products(organizationId: string, branchId: string): Promise<OrderProduct[]> {
    const [products, prices, links] = await Promise.all([
      this.sb
        .from('products')
        .select('id,name,sku,unit,quantity_precision,updated_at')
        .eq('organization_id', organizationId)
        .eq('active', true)
        .is('deleted_at', null)
        .order('name'),
      this.sb
        .from('branch_prices')
        .select('product_id,price_cents,updated_at')
        .eq('organization_id', organizationId)
        .eq('branch_id', branchId),
      this.sb.from('product_taxes').select('product_id,tax_id,updated_at').eq('organization_id', organizationId),
    ]);
    if (products.error) throw products.error;
    if (prices.error) throw prices.error;
    if (links.error) throw links.error;
    const taxIds = [...new Set((links.data ?? []).map((link) => link.tax_id))];
    const { data: taxes, error: taxError } = taxIds.length
      ? await this.sb
          .from('taxes')
          .select('id,rate_basis_points,included_in_price,updated_at')
          .in('id', taxIds)
          .is('deleted_at', null)
      : { data: [], error: null };
    if (taxError) throw taxError;
    const taxById = new Map((taxes ?? []).map((tax) => [tax.id, tax]));
    const linkByProduct = new Map(
      (links.data ?? []).filter((link) => taxById.has(link.tax_id)).map((link) => [link.product_id, link]),
    );
    const byProduct = new Map((prices.data ?? []).map((price) => [price.product_id, price]));
    return (products.data ?? [])
      .filter((product) => byProduct.has(product.id))
      .map((product) => {
        const price = byProduct.get(product.id)!;
        const taxLink = linkByProduct.get(product.id);
        const tax = taxLink ? taxById.get(taxLink.tax_id) : undefined;
        return {
          id: product.id,
          name: product.name,
          sku: product.sku ?? '',
          unit: product.unit,
          quantity_precision: product.quantity_precision,
          price_cents: Number(price.price_cents),
          product_updated_at: product.updated_at,
          price_updated_at: price.updated_at,
          tax_id: taxLink?.tax_id ?? null,
          tax_rate_basis_points: Number(tax?.rate_basis_points ?? 0),
          tax_included_in_price: Boolean(tax?.included_in_price ?? false),
          tax_updated_at: tax?.updated_at ?? null,
          tax_link_updated_at: taxLink?.updated_at ?? null,
        };
      });
  }

  async list(
    organizationId: string,
    branchId: string,
    filters: { query: string; status: string; limit: number; offset: number },
  ): Promise<{ orders: BranchOrder[]; totalCount: number }> {
    const { data, error } = await this.sb.rpc('search_branch_orders', {
      p_organization_id: organizationId,
      p_branch_id: branchId,
      p_query: filters.query,
      p_status: filters.status,
      p_limit: filters.limit,
      p_offset: filters.offset,
    });
    if (error) {
      if (/PGRST202|search_branch_orders|schema cache/i.test(`${error.code} ${error.message}`)) {
        throw new Error('Aplica la migración 20261226 para habilitar la búsqueda y paginación de comandas.');
      }
      throw error;
    }
    const result = data as { orders?: BranchOrder[]; total_count?: number } | null;
    const orders = Array.isArray(result?.orders) ? result.orders : [];
    return {
      orders: orders.map((order) => ({
        ...order,
        revision: Number(order.revision),
        items: (order.items ?? []).map((item) => ({
          ...item,
          quantity_precision: Number(item.quantity_precision),
          quantity_milli: Number(item.quantity_milli),
          unit_price_cents: Number(item.unit_price_cents),
          tax_rate_basis_points: Number(item.tax_rate_basis_points),
        })),
      })),
      totalCount: Number(result?.total_count ?? 0),
    };
  }

  async create(
    id: string,
    organizationId: string,
    branchId: string,
    type: OrderType,
    tableLabel: string,
    customerName: string,
    notes: string,
    items: { product: OrderProduct; quantity: number; note: string }[],
  ): Promise<void> {
    const { error } = await this.sb.rpc('create_order', {
      p_order_id: id,
      p_organization_id: organizationId,
      p_branch_id: branchId,
      p_order_type: type,
      p_table_label: tableLabel,
      p_customer_name: customerName,
      p_notes: notes,
      p_items: items.map((item) => ({
        product_id: item.product.id,
        quantity_milli: Math.round(item.quantity * 1000),
        product_updated_at: item.product.product_updated_at,
        price_updated_at: item.product.price_updated_at,
        tax_id: item.product.tax_id,
        tax_updated_at: item.product.tax_updated_at,
        tax_link_updated_at: item.product.tax_link_updated_at,
        note: item.note,
      })),
    });
    if (error) throw error;
  }

  async changeStatus(order: BranchOrder, status: OrderStatus, reason = ''): Promise<void> {
    const { error } = await this.sb.rpc('change_order_status', {
      p_order_id: order.id,
      p_organization_id: order.organization_id,
      p_branch_id: order.branch_id,
      p_status: status,
      p_reason: reason,
    });
    if (error) throw error;
  }

  async edit(
    order: BranchOrder,
    type: OrderType,
    tableLabel: string,
    customerName: string,
    notes: string,
    reason: string,
    items: { product: OrderProduct; quantity: number; note: string }[],
  ): Promise<void> {
    const { error } = await this.sb.rpc('edit_order', {
      p_order_id: order.id,
      p_organization_id: order.organization_id,
      p_branch_id: order.branch_id,
      p_expected_revision: order.revision,
      p_order_type: type,
      p_table_label: tableLabel,
      p_customer_name: customerName,
      p_notes: notes,
      p_reason: reason,
      p_items: items.map((item) => ({
        product_id: item.product.id,
        quantity_milli: Math.round(item.quantity * 1000),
        product_updated_at: item.product.product_updated_at,
        price_updated_at: item.product.price_updated_at,
        tax_id: item.product.tax_id,
        tax_updated_at: item.product.tax_updated_at,
        tax_link_updated_at: item.product.tax_link_updated_at,
        note: item.note,
      })),
    });
    if (error) throw error;
  }

  async checkout(
    order: BranchOrder,
    cashSessionId: string,
    paymentMethod: 'cash' | 'card' | 'transfer',
    receivedCents: number,
  ): Promise<OrderSaleReceipt> {
    const { data, error } = await this.sb.rpc('complete_order_sale', {
      p_order_id: order.id,
      p_organization_id: order.organization_id,
      p_branch_id: order.branch_id,
      p_cash_session_id: cashSessionId,
      p_payment_method: paymentMethod,
      p_received_cents: receivedCents,
    });
    if (error) throw error;
    return data as unknown as OrderSaleReceipt;
  }

  async checkoutSplit(
    order: BranchOrder,
    cashSessionId: string,
    payments: OrderSplitPayment[],
  ): Promise<OrderSaleReceipt> {
    const { data, error } = await this.sb.rpc('complete_order_sale_v2', {
      p_order_id: order.id,
      p_organization_id: order.organization_id,
      p_branch_id: order.branch_id,
      p_cash_session_id: cashSessionId,
      p_payments: payments,
    });
    if (error) {
      if (/complete_order_sale_v2|schema cache/i.test(error.message))
        throw new Error('Aplica la migración 20261224 para habilitar pagos divididos en comandas.');
      throw error;
    }
    return data as unknown as OrderSaleReceipt;
  }

  async events(order: BranchOrder): Promise<OrderEvent[]> {
    const { data, error } = await this.sb
      .from('order_events')
      .select('id,event_type,actor_id,from_status,to_status,details,created_at')
      .eq('order_id', order.id)
      .eq('organization_id', order.organization_id)
      .eq('branch_id', order.branch_id)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    return (data ?? []) as OrderEvent[];
  }
}
