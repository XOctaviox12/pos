import { Injectable, inject } from '@angular/core';

import { SUPABASE } from '../../core/auth/supabase.client';

export interface InventoryProduct {
  id: string;
  organization_id: string;
  name: string;
  sku: string;
  unit: string;
  quantity_precision: number;
  track_inventory: boolean;
  on_hand_milli: number;
  minimum_quantity_milli: number | null;
  is_low_stock: boolean;
}

export interface InventoryMovement {
  id: string;
  product_id: string;
  movement_type:
    'sale' | 'receive' | 'waste' | 'adjustment' | 'count' | 'transfer_out' | 'transfer_in' | 'transfer_return';
  quantity_delta_milli: number;
  note: string;
  created_at: string;
}

export interface InventoryBranchOption {
  id: string;
  name: string;
}

export interface InventoryTransferItem {
  product_id: string;
  product_name: string;
  sku: string;
  unit: string;
  quantity_precision: number;
  quantity_milli: number;
  received_quantity_milli: number | null;
  discrepancy_reason: string;
  discrepancy_cost_cents: number;
}

export interface InventoryTransfer {
  id: string;
  source_branch_id: string;
  destination_branch_id: string;
  created_by: string;
  status: 'in_transit' | 'partially_received' | 'received' | 'received_with_difference' | 'cancelled';
  note: string;
  resolution_reason: string;
  created_at: string;
  items: InventoryTransferItem[];
  receipts?: InventoryTransferReceipt[];
}

export interface InventoryTransferReceipt {
  id: string;
  transfer_id: string;
  receipt_details: {
    product_id: string;
    quantity_milli: number;
    remaining_milli: number;
    closed_shortage: boolean;
    reason: string;
  }[];
  created_at: string;
}

interface InventoryBalanceRow {
  product_id: string;
  on_hand_milli: number | string;
  minimum_quantity_milli?: number | string | null;
  is_low_stock?: boolean;
}

@Injectable({ providedIn: 'root' })
export class InventoryService {
  private readonly sb = inject(SUPABASE);
  transferSchemaAvailable = true;
  transferReceiptHistoryAvailable = true;

  async transferBranches(organizationId: string, sourceBranchId: string): Promise<InventoryBranchOption[]> {
    const { data, error } = await this.sb.rpc('inventory_transfer_branches', {
      p_organization_id: organizationId,
      p_source_branch_id: sourceBranchId,
    });
    if (error) {
      if (this.isMissingTransferSchema(error)) {
        this.transferSchemaAvailable = false;
        return [];
      }
      throw this.transferError(error);
    }
    return (data ?? []) as InventoryBranchOption[];
  }

  async transfers(organizationId: string, branchId: string): Promise<InventoryTransfer[]> {
    const { data, error } = await this.sb
      .from('inventory_transfers')
      .select('id,source_branch_id,destination_branch_id,created_by,status,note,resolution_reason,created_at')
      .eq('organization_id', organizationId)
      .or(`source_branch_id.eq.${branchId},destination_branch_id.eq.${branchId}`)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) {
      if (this.isMissingTransferSchema(error)) {
        this.transferSchemaAvailable = false;
        return [];
      }
      throw this.transferError(error);
    }
    const transfers = data ?? [];
    if (!transfers.length) return [];
    const { data: items, error: itemsError } = await this.sb
      .from('inventory_transfer_items')
      .select(
        'transfer_id,product_id,product_name,sku,unit,quantity_precision,quantity_milli,received_quantity_milli,discrepancy_reason,discrepancy_cost_cents',
      )
      .in(
        'transfer_id',
        transfers.map((transfer) => transfer.id),
      );
    if (itemsError) {
      if (this.isMissingTransferSchema(itemsError)) {
        this.transferSchemaAvailable = false;
        return [];
      }
      throw this.transferError(itemsError);
    }
    const itemsByTransfer = new Map<string, InventoryTransferItem[]>();
    for (const item of items ?? []) {
      const rows = itemsByTransfer.get(item.transfer_id) ?? [];
      rows.push({
        ...item,
        quantity_milli: Number(item.quantity_milli),
        received_quantity_milli: item.received_quantity_milli === null ? null : Number(item.received_quantity_milli),
        discrepancy_cost_cents: Number(item.discrepancy_cost_cents ?? 0),
      });
      itemsByTransfer.set(item.transfer_id, rows);
    }
    let receiptsByTransfer = new Map<string, InventoryTransferReceipt[]>();
    if (this.transferReceiptHistoryAvailable) {
      const { data: receipts, error: receiptsError } = await this.sb
        .from('inventory_transfer_receipts')
        .select('id,transfer_id,receipt_details,created_at')
        .eq('organization_id', organizationId)
        .in(
          'transfer_id',
          transfers.map((transfer) => transfer.id),
        )
        .order('created_at');
      if (receiptsError) {
        if (this.isMissingTransferReceiptSchema(receiptsError)) this.transferReceiptHistoryAvailable = false;
        else throw this.transferError(receiptsError);
      } else {
        receiptsByTransfer = new Map<string, InventoryTransferReceipt[]>();
        for (const receipt of receipts ?? []) {
          const list = receiptsByTransfer.get(receipt.transfer_id) ?? [];
          list.push({
            ...receipt,
            receipt_details: receipt.receipt_details as InventoryTransferReceipt['receipt_details'],
          });
          receiptsByTransfer.set(receipt.transfer_id, list);
        }
        this.transferReceiptHistoryAvailable = true;
      }
    }
    return transfers.map((transfer) => ({
      ...transfer,
      items: itemsByTransfer.get(transfer.id) ?? [],
      receipts: receiptsByTransfer.get(transfer.id) ?? [],
    })) as InventoryTransfer[];
  }

  async createTransfer(
    transferId: string,
    organizationId: string,
    sourceBranchId: string,
    destinationBranchId: string,
    items: { product_id: string; quantity_milli: number }[],
    note: string,
  ): Promise<void> {
    const { error } = await this.sb.rpc('create_inventory_transfer', {
      p_transfer_id: transferId,
      p_organization_id: organizationId,
      p_source_branch_id: sourceBranchId,
      p_destination_branch_id: destinationBranchId,
      p_items: items,
      p_note: note,
    });
    if (error) throw this.transferError(error);
  }

  async receiveTransfer(
    transferId: string,
    receiptId: string,
    organizationId: string,
    receivedItems: { product_id: string; quantity_milli: number; discrepancy_reason: string }[],
    closeShortages: boolean,
  ): Promise<{ status: InventoryTransfer['status'] }> {
    const { data, error } = await this.sb.rpc('receive_inventory_transfer', {
      p_transfer_id: transferId,
      p_receipt_id: receiptId,
      p_organization_id: organizationId,
      p_received_items: receivedItems,
      p_close_shortages: closeShortages,
    });
    if (error) throw this.transferError(error);
    return data as { status: InventoryTransfer['status'] };
  }

  async cancelTransfer(transferId: string, organizationId: string, reason: string): Promise<void> {
    const { error } = await this.sb.rpc('cancel_inventory_transfer', {
      p_transfer_id: transferId,
      p_organization_id: organizationId,
      p_reason: reason,
    });
    if (error) throw this.transferError(error);
  }

  async list(organizationId: string, branchId: string): Promise<InventoryProduct[]> {
    const [products, balancesResult, settings] = await Promise.all([
      this.sb
        .from('products')
        .select('id, organization_id, name, sku, unit, quantity_precision')
        .eq('organization_id', organizationId)
        .eq('active', true)
        .is('deleted_at', null)
        .order('name'),
      this.sb
        .from('inventory_balances')
        .select('product_id, on_hand_milli, minimum_quantity_milli, is_low_stock')
        .eq('organization_id', organizationId)
        .eq('branch_id', branchId),
      this.sb
        .from('branch_inventory_settings')
        .select('product_id, enabled')
        .eq('organization_id', organizationId)
        .eq('branch_id', branchId),
    ]);
    if (products.error) throw products.error;
    let balances = balancesResult as unknown as {
      data: InventoryBalanceRow[] | null;
      error: { code?: string; message?: string } | null;
    };
    if (balances.error && this.isMissingMinimumColumn(balances.error)) {
      balances = (await this.sb
        .from('inventory_balances')
        .select('product_id, on_hand_milli')
        .eq('organization_id', organizationId)
        .eq('branch_id', branchId)) as unknown as typeof balances;
    }
    if (balances.error) throw balances.error;
    if (settings.error) throw settings.error;
    const stock = new Map(
      (balances.data ?? []).map((row) => [
        row.product_id,
        {
          onHand: Number(row.on_hand_milli),
          minimum: row.minimum_quantity_milli === undefined ? null : Number(row.minimum_quantity_milli),
          isLow: row.is_low_stock === true,
        },
      ]),
    );
    const tracking = new Map((settings.data ?? []).map((row) => [row.product_id, row.enabled]));
    return (products.data ?? []).map((product) => ({
      ...product,
      sku: product.sku ?? '',
      track_inventory: tracking.get(product.id) ?? false,
      on_hand_milli: stock.get(product.id)?.onHand ?? 0,
      minimum_quantity_milli: stock.get(product.id)?.minimum ?? null,
      is_low_stock: stock.get(product.id)?.isLow ?? false,
    })) as InventoryProduct[];
  }

  async setMinimum(product: InventoryProduct, branchId: string, minimumMilli: number | null): Promise<void> {
    const { error } = await this.sb.rpc('set_product_inventory_minimum', {
      p_product_id: product.id,
      p_organization_id: product.organization_id,
      p_branch_id: branchId,
      p_minimum_quantity_milli: minimumMilli,
    });
    if (error) {
      if (/PGRST202|Could not find the function/i.test(`${error.code} ${error.message}`)) {
        throw new Error('Aplica la migración 20261218 para configurar mínimos de inventario.');
      }
      throw error;
    }
  }

  async recent(organizationId: string, branchId: string): Promise<InventoryMovement[]> {
    const { data, error } = await this.sb
      .from('inventory_movements')
      .select('id, product_id, movement_type, quantity_delta_milli, note, created_at')
      .eq('organization_id', organizationId)
      .eq('branch_id', branchId)
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) throw error;
    return (data ?? []).map((movement) => ({
      ...movement,
      quantity_delta_milli: Number(movement.quantity_delta_milli),
    })) as InventoryMovement[];
  }

  async setTracking(product: InventoryProduct, branchId: string, enabled: boolean): Promise<void> {
    const { error } = await this.sb.rpc('set_product_inventory_tracking', {
      p_product_id: product.id,
      p_organization_id: product.organization_id,
      p_branch_id: branchId,
      p_enabled: enabled,
    });
    if (error) throw error;
  }

  async record(
    movementId: string,
    product: InventoryProduct,
    branchId: string,
    kind: 'receive' | 'waste' | 'adjustment' | 'count',
    quantityMilli: number,
    note: string,
  ): Promise<{ movement_delta_milli: number; on_hand_milli: number }> {
    const { data, error } = await this.sb.rpc('record_inventory_change', {
      p_movement_id: movementId,
      p_product_id: product.id,
      p_organization_id: product.organization_id,
      p_branch_id: branchId,
      p_movement_type: kind,
      p_quantity_milli: quantityMilli,
      p_note: note,
    });
    if (error) throw error;
    return data as unknown as { movement_delta_milli: number; on_hand_milli: number };
  }

  private isMissingMinimumColumn(error: { code?: string; message?: string }): boolean {
    return (
      ['42703', 'PGRST204'].includes(error.code ?? '') &&
      /minimum_quantity_milli|is_low_stock/i.test(error.message ?? '')
    );
  }

  private transferError(error: { code?: string; message: string }): Error {
    if (
      /receive_inventory_transfer|function/i.test(error.message) &&
      /PGRST202|42883|schema cache/i.test(`${error.code} ${error.message}`)
    ) {
      return new Error('Aplica la migración 20261228 para habilitar recepciones parciales de traspasos.');
    }
    if (
      /inventory_transfer|inventory_transfers|inventory_transfer_items/i.test(error.message) &&
      /PGRST202|PGRST205|schema cache|does not exist/i.test(`${error.code} ${error.message}`)
    ) {
      return new Error('Aplica la migración 20261225 para habilitar transferencias entre sucursales.');
    }
    return new Error(error.message);
  }

  private isMissingTransferSchema(error: { code?: string; message?: string }): boolean {
    return (
      ['PGRST202', 'PGRST205', '42P01'].includes(error.code ?? '') &&
      /inventory_transfer|schema cache|does not exist/i.test(error.message ?? '')
    );
  }

  private isMissingTransferReceiptSchema(error: { code?: string; message?: string }): boolean {
    return (
      ['42P01', 'PGRST200', 'PGRST205'].includes(error.code ?? '') ||
      /inventory_transfer_receipts|schema cache/i.test(error.message ?? '')
    );
  }
}
