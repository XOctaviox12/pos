import { Injectable, inject } from '@angular/core';

import { SUPABASE } from '../../core/auth/supabase.client';

import type {
  CatalogOutboxItem,
  CatalogSnapshot,
  LocalCategory,
  LocalPrice,
  LocalProduct,
} from './catalog.local-store';
import { CatalogLocalStore } from './catalog.local-store';

export interface CatalogLoadResult extends CatalogSnapshot {
  syncError: string;
}

export interface CatalogTax {
  id: string;
  organization_id: string;
  name: string;
  rate_basis_points: number;
  included_in_price: boolean;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProductTaxLink {
  tax_id: string;
  updated_at: string;
}

@Injectable({ providedIn: 'root' })
export class CatalogService {
  private readonly sb = inject(SUPABASE);
  private readonly local = new CatalogLocalStore();

  async listTaxes(organizationId: string): Promise<CatalogTax[]> {
    const { data, error } = await this.sb
      .from('taxes')
      .select('id, organization_id, name, rate_basis_points, included_in_price, deleted_at, created_at, updated_at')
      .eq('organization_id', organizationId)
      .is('deleted_at', null)
      .order('name');
    if (error) throw error;
    return (data ?? []) as CatalogTax[];
  }

  async productTaxLinks(organizationId: string): Promise<Record<string, ProductTaxLink>> {
    try {
      const { data, error } = await this.sb
        .from('product_taxes')
        .select('product_id,tax_id,updated_at')
        .eq('organization_id', organizationId);
      if (error) throw error;
      const links = Object.fromEntries(
        (data ?? []).map((row) => [row.product_id, { tax_id: row.tax_id, updated_at: row.updated_at }]),
      ) as Record<string, ProductTaxLink>;
      try {
        localStorage.setItem(`pos.catalog-tax-links.${organizationId}`, JSON.stringify(links));
      } catch {
        /* optional local cache */
      }
      return links;
    } catch (error) {
      if (this.isMissingTaxSchema(error)) return {};
      if (!navigator.onLine) {
        try {
          return JSON.parse(localStorage.getItem(`pos.catalog-tax-links.${organizationId}`) ?? '{}') as Record<
            string,
            ProductTaxLink
          >;
        } catch {
          return {};
        }
      }
      throw error;
    }
  }

  async assignProductTax(organizationId: string, productId: string, taxId: string | null): Promise<void> {
    const { error } = await this.sb.rpc('assign_product_tax', {
      p_org: organizationId,
      p_product: productId,
      p_tax: taxId,
    });
    if (error) {
      if (/PGRST202|Could not find the function/i.test(`${'code' in error ? error.code : ''} ${error.message}`)) {
        throw new Error('La asignación fiscal requiere aplicar la migración 20261215 en Supabase.');
      }
      throw error;
    }
  }

  private isMissingTaxSchema(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const code = 'code' in error ? String(error.code) : '';
    const message = 'message' in error ? String(error.message) : '';
    return (code === '42P01' || code === 'PGRST205') && /product_taxes|schema cache|relation/i.test(message);
  }

  async saveTax(
    organizationId: string,
    current: CatalogTax | null,
    name: string,
    rateBasisPoints: number,
    included: boolean,
  ): Promise<void> {
    const values = {
      organization_id: organizationId,
      name: name.trim(),
      rate_basis_points: rateBasisPoints,
      included_in_price: included,
      deleted_at: null,
    };
    const query = current
      ? this.sb.from('taxes').update(values).eq('id', current.id).eq('organization_id', organizationId)
      : this.sb.from('taxes').insert(values);
    const { error } = await query;
    if (error) throw error;
  }

  async deactivateTax(tax: CatalogTax): Promise<void> {
    const { error } = await this.sb
      .from('taxes')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', tax.id)
      .eq('organization_id', tax.organization_id);
    if (error) throw error;
  }

  async pending(organizationId: string): Promise<CatalogOutboxItem[]> {
    return this.local.pending(organizationId);
  }

  async load(organizationId: string, branchId: string): Promise<CatalogLoadResult> {
    let syncError = '';
    try {
      await this.sync(organizationId, branchId);
    } catch (error) {
      syncError = error instanceof Error ? error.message : 'Sin conexión; se muestran los datos locales.';
    }
    const snapshot = await this.local.read(organizationId, branchId);
    return { ...snapshot, syncError };
  }

  async saveCategory(
    organizationId: string,
    current: LocalCategory | null,
    name: string,
    color: string,
    pending: CatalogSnapshot['pending'],
  ): Promise<string> {
    const existingPending =
      current && pending.find((item) => item.entity === 'category' && item.entity_id === current.id);
    const now = new Date().toISOString();
    const category: LocalCategory = {
      id: current?.id ?? crypto.randomUUID(),
      organization_id: organizationId,
      name: name.trim(),
      color,
      deleted_at: null,
      updated_at: now,
    };
    await this.local.saveCategory(
      category,
      existingPending ? existingPending.base_updated_at : (current?.updated_at ?? null),
    );
    return category.id;
  }

  async saveProduct(
    organizationId: string,
    branchId: string,
    current: LocalProduct | null,
    values: Omit<LocalProduct, 'id' | 'organization_id' | 'updated_at' | 'deleted_at' | 'price_updated_at'>,
    pending: CatalogSnapshot['pending'],
  ): Promise<string> {
    const existingPending =
      current &&
      pending.find((item) => item.entity === 'product' && item.entity_id === current.id && item.branch_id === branchId);
    const now = new Date().toISOString();
    const product: LocalProduct = {
      ...values,
      id: current?.id ?? crypto.randomUUID(),
      organization_id: organizationId,
      deleted_at: null,
      updated_at: now,
      price_updated_at: now,
    };
    await this.local.saveProduct(
      product,
      branchId,
      existingPending ? existingPending.base_updated_at : (current?.updated_at ?? null),
      existingPending ? existingPending.base_price_updated_at : (current?.price_updated_at ?? null),
    );
    return product.id;
  }

  async deactivateCategory(category: LocalCategory): Promise<void> {
    const pending = (await this.local.pending(category.organization_id)).find(
      (item) => item.entity === 'category' && item.entity_id === category.id,
    );
    await this.local.deactivateCategory(category, pending?.base_updated_at ?? category.updated_at);
  }

  async deactivateProduct(product: LocalProduct, branchId: string): Promise<void> {
    const pending = (await this.local.pending(product.organization_id)).find(
      (item) => item.entity === 'product' && item.entity_id === product.id && item.branch_id === branchId,
    );
    await this.local.deactivateProduct(
      product,
      branchId,
      pending?.base_updated_at ?? product.updated_at,
      pending?.base_price_updated_at ?? product.price_updated_at,
    );
  }

  private async sync(organizationId: string, branchId: string): Promise<void> {
    const pending = await this.local.pending(organizationId);
    for (const item of pending) {
      const result = item.entity === 'category' ? await this.syncCategory(item) : await this.syncProduct(item);
      // A false result means the server version changed; the following pull wins.
      if (typeof result === 'boolean') await this.local.removePending(item.id);
    }

    const [categories, products, prices] = await Promise.all([
      this.sb
        .from('categories')
        .select('id, organization_id, name, color, deleted_at, updated_at')
        .eq('organization_id', organizationId),
      this.sb
        .from('products')
        .select(
          'id, organization_id, category_id, sku, barcode, name, description, unit, quantity_precision, active, deleted_at, updated_at',
        )
        .eq('organization_id', organizationId),
      this.sb
        .from('branch_prices')
        .select('product_id, branch_id, organization_id, price_cents, cost_cents, updated_at')
        .eq('organization_id', organizationId)
        .eq('branch_id', branchId),
    ]);
    if (categories.error) throw categories.error;
    if (products.error) throw products.error;
    if (prices.error) throw prices.error;

    const remoteCategories = (categories.data ?? []) as LocalCategory[];
    const remoteProducts = (products.data ?? []).map((row) => ({
      ...(row as Omit<LocalProduct, 'price_cents' | 'cost_cents' | 'price_updated_at'>),
      sku: row.sku ?? '',
      barcode: row.barcode ?? '',
      price_cents: 0,
      cost_cents: null,
      price_updated_at: null,
    })) as LocalProduct[];
    const remotePrices = (prices.data ?? []).map((row) => ({
      ...(row as Omit<LocalPrice, 'id'>),
      id: `${row.branch_id}:${row.product_id}`,
      price_cents: Number(row.price_cents),
      cost_cents: row.cost_cents === null ? null : Number(row.cost_cents),
    })) as LocalPrice[];

    const priceByProduct = new Map(remotePrices.map((price) => [price.product_id, price]));
    for (const product of remoteProducts) {
      const price = priceByProduct.get(product.id);
      if (price) {
        product.price_cents = price.price_cents;
        product.cost_cents = price.cost_cents;
        product.price_updated_at = price.updated_at;
      }
    }
    await this.local.mergeRemote(remoteCategories, remoteProducts, remotePrices);
  }

  private async syncCategory(item: Awaited<ReturnType<CatalogLocalStore['pending']>>[number]): Promise<boolean> {
    if (item.operation === 'deactivate') {
      const { data, error } = await this.sb.rpc('deactivate_catalog_category', {
        p_id: item.entity_id,
        p_organization_id: item.organization_id,
        p_base_updated_at: item.base_updated_at,
      });
      if (error) throw error;
      return data as boolean;
    }
    const { data, error } = await this.sb.rpc('save_catalog_category', {
      p_id: item.entity_id,
      p_organization_id: item.organization_id,
      p_name: item.payload['name'],
      p_color: item.payload['color'],
      p_base_updated_at: item.base_updated_at,
    });
    if (error) throw error;
    return data as boolean;
  }

  private async syncProduct(item: Awaited<ReturnType<CatalogLocalStore['pending']>>[number]): Promise<boolean> {
    if (item.operation === 'deactivate') {
      const { data, error } = await this.sb.rpc('deactivate_catalog_product', {
        p_id: item.entity_id,
        p_organization_id: item.organization_id,
        p_branch_id: item.branch_id,
        p_base_updated_at: item.base_updated_at,
        p_base_price_updated_at: item.base_price_updated_at,
      });
      if (error) throw error;
      return data as boolean;
    }
    const { data, error } = await this.sb.rpc('save_catalog_product', {
      p_id: item.entity_id,
      p_organization_id: item.organization_id,
      p_branch_id: item.branch_id,
      p_category_id: item.payload['category_id'],
      p_sku: item.payload['sku'],
      p_barcode: item.payload['barcode'],
      p_name: item.payload['name'],
      p_description: item.payload['description'],
      p_unit: item.payload['unit'],
      p_quantity_precision: item.payload['quantity_precision'],
      p_price_cents: item.payload['price_cents'],
      p_cost_cents: item.payload['cost_cents'],
      p_base_updated_at: item.base_updated_at,
      p_base_price_updated_at: item.base_price_updated_at,
    });
    if (error) throw error;
    return data as boolean;
  }
}
