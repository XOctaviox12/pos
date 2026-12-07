import type {
  CatalogOutboxItem,
  CatalogSnapshot,
  LocalCategory,
  LocalPrice,
  LocalProduct,
} from '../app/features/catalog/catalog.local-store';
import type { HeldSaleDraft, LocalSale } from '../app/features/sales/sales.local-store';

declare global {
  interface Window {
    posBridge?: {
      catalog?: {
        read(organizationId: string, branchId: string): Promise<CatalogSnapshot>;
        saveCategory(category: LocalCategory, baseUpdatedAt: string | null): Promise<void>;
        saveProduct(
          product: LocalProduct,
          branchId: string,
          baseUpdatedAt: string | null,
          basePriceUpdatedAt: string | null,
        ): Promise<void>;
        deactivateCategory(category: LocalCategory, baseUpdatedAt: string): Promise<void>;
        deactivateProduct(
          product: LocalProduct,
          branchId: string,
          baseUpdatedAt: string,
          basePriceUpdatedAt: string | null,
        ): Promise<void>;
        pending(organizationId: string): Promise<CatalogOutboxItem[]>;
        removePending(id: string): Promise<void>;
        mergeRemote(categories: LocalCategory[], products: LocalProduct[], prices: LocalPrice[]): Promise<void>;
      };
      sales?: {
        create(sale: LocalSale): Promise<void>;
        pending(organizationId: string, branchId: string): Promise<LocalSale[]>;
        list(organizationId: string, branchId: string): Promise<LocalSale[]>;
        markSynced(saleId: string, totalCents: number, changeCents: number): Promise<void>;
        markConflict(saleId: string, error: string): Promise<void>;
        discard(saleId: string): Promise<void>;
        saveDraft(draft: HeldSaleDraft): Promise<void>;
        listDrafts(organizationId: string, branchId: string): Promise<HeldSaleDraft[]>;
        deleteDraft(id: string, organizationId: string, branchId: string): Promise<void>;
      };
      printReceipt?(
        receipt: {
          organization: string;
          branch: string;
          id: string;
          created_at: string;
          status: string;
          subtotal_cents: number;
          tax_cents: number;
          total_cents: number;
          items: { product_name: string; sku: string; unit: string; quantity_milli: number; total_cents: number }[];
          payments: { method: string; amount_cents: number; received_cents: number; change_cents: number }[];
        },
        target: { mode: 'tcp'; host: string; port: number } | { mode: 'share'; name: string; computer?: string },
        columns: 32 | 48,
      ): Promise<void>;
    };
  }
}

export {};
