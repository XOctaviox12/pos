import { Injectable, inject } from '@angular/core';

import { SUPABASE } from '../../core/auth/supabase.client';
import type { LocalProduct, LocalPrice } from '../catalog/catalog.local-store';
import { CatalogLocalStore } from '../catalog/catalog.local-store';

import type { HeldSaleDraft, LocalSale, LocalSaleItem } from './sales.local-store';
import { SalesLocalStore } from './sales.local-store';

export interface SaleProduct {
  id: string;
  organization_id: string;
  name: string;
  sku: string;
  barcode: string;
  unit: string;
  quantity_precision: number;
  price_cents: number;
  price_updated_at: string | null;
  product_updated_at: string;
  tax_id: string | null;
  tax_rate_basis_points: number;
  tax_included_in_price: boolean;
  tax_updated_at: string | null;
  tax_link_updated_at: string | null;
}

export interface SaleLineInput {
  product_id: string;
  quantity_milli: number;
}

export interface SaleReceipt {
  sale_id: string;
  total_cents: number;
  change_cents: number;
  replayed: boolean;
  pending: boolean;
  tax_cents?: number;
  payments?: { method: 'cash' | 'card' | 'transfer'; amount_cents: number }[];
}

export interface SplitPaymentInput {
  method: 'cash' | 'card' | 'transfer';
  amount_cents: number;
}

export interface SaleCatalogResult {
  products: SaleProduct[];
  offline: boolean;
}

@Injectable({ providedIn: 'root' })
export class SalesService {
  private readonly sb = inject(SUPABASE);
  private readonly local = new SalesLocalStore();
  private readonly catalogLocal = new CatalogLocalStore();

  async products(organizationId: string, branchId: string): Promise<SaleCatalogResult> {
    try {
      const [products, prices, links] = await Promise.all([
        this.sb
          .from('products')
          .select(
            'id, organization_id, category_id, name, description, sku, barcode, unit, quantity_precision, active, deleted_at, updated_at',
          )
          .eq('organization_id', organizationId)
          .eq('active', true)
          .is('deleted_at', null)
          .order('name'),
        this.sb
          .from('branch_prices')
          .select('product_id, branch_id, organization_id, price_cents, cost_cents, updated_at')
          .eq('organization_id', organizationId)
          .eq('branch_id', branchId),
        this.sb.from('product_taxes').select('product_id,tax_id,updated_at').eq('organization_id', organizationId),
      ]);
      if (products.error) throw products.error;
      if (prices.error) throw prices.error;
      const taxLinksUnavailable = Boolean(links.error && this.isMissingTaxSchema(links.error));
      if (links.error && !taxLinksUnavailable) throw links.error;
      const taxLinks = taxLinksUnavailable ? [] : (links.data ?? []);
      const taxIds = [...new Set(taxLinks.map((row) => row.tax_id))];
      const { data: taxes, error: taxesError } = taxIds.length
        ? await this.sb
            .from('taxes')
            .select('id,rate_basis_points,included_in_price,updated_at')
            .in('id', taxIds)
            .is('deleted_at', null)
        : { data: [], error: null };
      if (taxesError) throw taxesError;
      const taxMap = new Map((taxes ?? []).map((tax) => [tax.id, tax]));
      const linkByProduct = new Map(
        taxLinks.filter((link) => taxMap.has(link.tax_id)).map((link) => [link.product_id, link]),
      );
      const taxCache = Object.fromEntries(
        [...linkByProduct].map(([productId, link]) => [
          productId,
          { ...taxMap.get(link.tax_id)!, tax_id: link.tax_id, tax_link_updated_at: link.updated_at },
        ]),
      );
      if (!taxLinksUnavailable) {
        try {
          localStorage.setItem(`pos.product-tax.${organizationId}`, JSON.stringify(taxCache));
        } catch {
          /* local cache is optional */
        }
      }
      const remoteProducts = (products.data ?? []).map((product) => ({
        ...product,
        sku: product.sku ?? '',
        barcode: product.barcode ?? '',
        price_cents: 0,
        cost_cents: null,
        price_updated_at: null,
      })) as LocalProduct[];
      const remotePrices = (prices.data ?? []).map((price) => ({
        ...price,
        id: `${price.branch_id}:${price.product_id}`,
        price_cents: Number(price.price_cents),
        cost_cents: price.cost_cents === null ? null : Number(price.cost_cents),
      })) as LocalPrice[];
      await this.catalogLocal.mergeRemote([], remoteProducts, remotePrices);
      const priceById = new Map(
        (prices.data ?? []).map((row) => [
          row.product_id,
          { cents: Number(row.price_cents), updatedAt: row.updated_at },
        ]),
      );
      return {
        offline: false,
        products: (products.data ?? [])
          .filter((product) => priceById.has(product.id))
          .map((product) => ({
            ...product,
            sku: product.sku ?? '',
            barcode: product.barcode ?? '',
            price_cents: priceById.get(product.id)!.cents,
            price_updated_at: priceById.get(product.id)!.updatedAt,
            product_updated_at: product.updated_at,
            tax_id: linkByProduct.get(product.id)?.tax_id ?? null,
            tax_rate_basis_points: linkByProduct.has(product.id)
              ? Number(taxMap.get(linkByProduct.get(product.id)!.tax_id)!.rate_basis_points)
              : 0,
            tax_included_in_price: linkByProduct.has(product.id)
              ? Boolean(taxMap.get(linkByProduct.get(product.id)!.tax_id)!.included_in_price)
              : false,
            tax_updated_at: linkByProduct.has(product.id)
              ? taxMap.get(linkByProduct.get(product.id)!.tax_id)!.updated_at
              : null,
            tax_link_updated_at: linkByProduct.get(product.id)?.updated_at ?? null,
          })) as SaleProduct[],
      };
    } catch (error) {
      const snapshot = await this.catalogLocal.read(organizationId, branchId);
      if (!snapshot.products.length) throw error;
      return {
        offline: true,
        products: snapshot.products
          .filter((product) => product.active && product.price_updated_at)
          .map((product) => ({
            ...this.offlineTaxFields(organizationId, product.id),
            id: product.id,
            organization_id: product.organization_id,
            name: product.name,
            sku: product.sku,
            barcode: product.barcode,
            unit: product.unit,
            quantity_precision: product.quantity_precision,
            price_cents: product.price_cents,
            price_updated_at: product.price_updated_at,
            product_updated_at: product.updated_at,
          })),
      };
    }
  }

  private offlineTaxFields(
    organizationId: string,
    productId: string,
  ): Pick<
    SaleProduct,
    'tax_id' | 'tax_rate_basis_points' | 'tax_included_in_price' | 'tax_updated_at' | 'tax_link_updated_at'
  > {
    try {
      const cache = JSON.parse(localStorage.getItem(`pos.product-tax.${organizationId}`) ?? '{}') as Record<
        string,
        {
          tax_id: string;
          rate_basis_points: number;
          included_in_price: boolean;
          updated_at: string;
          tax_link_updated_at: string;
        }
      >;
      const tax = cache[productId];
      return tax
        ? {
            tax_id: tax.tax_id,
            tax_rate_basis_points: Number(tax.rate_basis_points),
            tax_included_in_price: tax.included_in_price,
            tax_updated_at: tax.updated_at,
            tax_link_updated_at: tax.tax_link_updated_at,
          }
        : {
            tax_id: null,
            tax_rate_basis_points: 0,
            tax_included_in_price: false,
            tax_updated_at: null,
            tax_link_updated_at: null,
          };
    } catch {
      return {
        tax_id: null,
        tax_rate_basis_points: 0,
        tax_included_in_price: false,
        tax_updated_at: null,
        tax_link_updated_at: null,
      };
    }
  }

  async complete(
    saleId: string,
    organizationId: string,
    branchId: string,
    items: (SaleLineInput & { product: SaleProduct; total_cents: number })[],
    method: 'cash' | 'card' | 'transfer',
    receivedCents: number,
    cashSessionId: string | null,
    splitPayments?: SplitPaymentInput[],
  ): Promise<SaleReceipt> {
    if (splitPayments?.length) {
      if (!navigator.onLine)
        throw new Error('El pago dividido requiere conexión para confirmar todas las formas de pago.');
      const { data, error } = await this.sb.rpc('complete_sale_v6', {
        p_sale_id: saleId,
        p_organization_id: organizationId,
        p_branch_id: branchId,
        p_cash_session_id: cashSessionId,
        p_items: items.map((item) => ({
          product_id: item.product_id,
          quantity_milli: item.quantity_milli,
          price_updated_at: item.product.price_updated_at,
          product_updated_at: item.product.product_updated_at,
          tax_id: item.product.tax_id,
          tax_updated_at: item.product.tax_updated_at,
          tax_link_updated_at: item.product.tax_link_updated_at,
        })),
        p_payments: splitPayments,
      });
      if (error) {
        if (/complete_sale_v6|schema cache/i.test(error.message))
          throw new Error('Aplica la migración 20261224 para habilitar pagos divididos.');
        throw error;
      }
      return { ...(data as unknown as SaleReceipt), pending: false };
    }
    const totalCents = items.reduce((sum, item) => sum + item.total_cents, 0);
    const sale: LocalSale = {
      sale_id: saleId,
      organization_id: organizationId,
      branch_id: branchId,
      cash_session_id: cashSessionId,
      payment_method: method,
      items: items.map((item): LocalSaleItem => ({
        product_id: item.product_id,
        product_name: item.product.name,
        sku: item.product.sku,
        unit: item.product.unit,
        quantity_milli: item.quantity_milli,
        unit_price_cents: item.product.price_cents,
        price_updated_at: item.product.price_updated_at ?? '',
        product_updated_at: item.product.product_updated_at,
        tax_id: item.product.tax_id,
        tax_updated_at: item.product.tax_updated_at,
        tax_link_updated_at: item.product.tax_link_updated_at,
        total_cents: item.total_cents,
      })),
      total_cents: totalCents,
      received_cents: receivedCents,
      change_cents: Math.max(0, receivedCents - totalCents),
      created_at: new Date().toISOString(),
      status: 'pending',
      error: null,
    };
    if (sale.items.some((item) => !item.price_updated_at))
      throw new Error('El producto no tiene versión de precio sincronizada.');
    await this.local.create(sale);
    if (!navigator.onLine) return this.localReceipt(sale);
    try {
      const receipt = await this.push(sale);
      await this.local.markSynced(saleId, receipt.total_cents, receipt.change_cents);
      return { ...receipt, pending: false };
    } catch (error) {
      if (this.isTransportError(error)) return this.localReceipt(sale);
      await this.local.markConflict(saleId, this.errorText(error));
      throw error;
    }
  }

  async syncPending(
    organizationId: string,
    branchId: string,
  ): Promise<{ synced: number; pending: number; conflicts: number }> {
    if (!navigator.onLine)
      return { synced: 0, pending: (await this.local.pending(organizationId, branchId)).length, conflicts: 0 };
    const queue = await this.local.pending(organizationId, branchId);
    let synced = 0;
    let conflicts = 0;
    for (const sale of queue) {
      try {
        const receipt = await this.push(sale);
        await this.local.markSynced(sale.sale_id, receipt.total_cents, receipt.change_cents);
        synced++;
      } catch (error) {
        if (this.isTransportError(error)) break;
        await this.local.markConflict(sale.sale_id, this.errorText(error));
        conflicts++;
      }
    }
    return { synced, pending: (await this.local.pending(organizationId, branchId)).length, conflicts };
  }

  async localSales(organizationId: string, branchId: string): Promise<LocalSale[]> {
    return this.local.list(organizationId, branchId);
  }

  async saveHeldDraft(draft: HeldSaleDraft): Promise<void> {
    return this.local.saveDraft(draft);
  }

  async heldDrafts(organizationId: string, branchId: string): Promise<HeldSaleDraft[]> {
    return this.local.listDrafts(organizationId, branchId);
  }

  async deleteHeldDraft(draft: Pick<HeldSaleDraft, 'id' | 'organization_id' | 'branch_id'>): Promise<void> {
    return this.local.deleteDraft(draft);
  }

  async discardConflict(saleId: string): Promise<void> {
    return this.local.discard(saleId);
  }

  private async push(sale: LocalSale): Promise<SaleReceipt> {
    const args = {
      p_sale_id: sale.sale_id,
      p_organization_id: sale.organization_id,
      p_branch_id: sale.branch_id,
      p_cash_session_id: sale.cash_session_id,
      p_items: sale.items.map((item) => ({
        product_id: item.product_id,
        quantity_milli: item.quantity_milli,
        price_updated_at: item.price_updated_at,
        product_updated_at: item.product_updated_at,
        tax_id: item.tax_id,
        tax_updated_at: item.tax_updated_at,
        tax_link_updated_at: item.tax_link_updated_at,
      })),
      p_payment_method: sale.payment_method,
      p_received_cents: sale.received_cents,
    };
    let { data, error } = await this.sb.rpc('complete_sale_v5', args);
    if (error && this.isMissingTaxSchema(error) && sale.items.every((item) => !item.tax_id)) {
      ({ data, error } = await this.sb.rpc('complete_sale_v4', args));
    }
    if (error) throw error;
    return data as unknown as SaleReceipt;
  }

  private isMissingTaxSchema(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const code = 'code' in error ? String(error.code) : '';
    const message = 'message' in error ? String(error.message) : this.errorText(error);
    return code === '42P01' || code === 'PGRST202' || code === 'PGRST205'
      ? /product_taxes|complete_sale_v5|schema cache|relation/i.test(message)
      : /relation .*product_taxes.* does not exist|Could not find the function public\.complete_sale_v5/i.test(message);
  }

  private localReceipt(sale: LocalSale): SaleReceipt {
    return {
      sale_id: sale.sale_id,
      total_cents: sale.total_cents,
      change_cents: sale.change_cents,
      replayed: false,
      pending: true,
    };
  }

  private isTransportError(error: unknown): boolean {
    if (!navigator.onLine || error instanceof TypeError) return true;
    const name = error && typeof error === 'object' && 'name' in error ? String(error.name) : '';
    const message = this.errorText(error);
    return /fetch|network|offline|connection/i.test(`${name} ${message}`);
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : 'No se pudo completar la operación.';
  }
}
