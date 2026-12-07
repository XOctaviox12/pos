import { Component, DestroyRef, HostListener, inject, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import {
  IonButton,
  IonContent,
  IonHeader,
  IonInput,
  IonLabel,
  IonSelect,
  IonSelectOption,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';

import { AuthService } from '../../core/auth/auth.service';
import { CashService, type CashSession } from '../cash/cash.service';

import type { HeldSaleDraft, LocalSale } from './sales.local-store';
import type { SaleProduct, SplitPaymentInput } from './sales.service';
import { SalesService } from './sales.service';

interface CartLine {
  product: SaleProduct;
  quantity: number;
}

@Component({
  selector: 'app-sales',
  templateUrl: './sales.page.html',
  styleUrl: './sales.page.scss',
  imports: [
    FormsModule,
    IonButton,
    IonContent,
    IonHeader,
    IonInput,
    IonLabel,
    IonSelect,
    IonSelectOption,
    IonTitle,
    IonToolbar,
  ],
})
export class SalesPage {
  readonly paymentMethods = ['cash', 'card', 'transfer'] as const;
  readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly sales = inject(SalesService);
  private readonly cash = inject(CashService);
  private readonly router = inject(Router);
  @ViewChild('productSearchInput') private productSearchInput?: IonInput;

  products: SaleProduct[] = [];
  cart = new Map<string, CartLine>();
  search = '';
  paymentMethod: 'cash' | 'card' | 'transfer' = 'cash';
  received = 0;
  splitPaymentEnabled = false;
  splitPayments: { method: 'cash' | 'card' | 'transfer'; amount: number }[] = [
    { method: 'cash', amount: 0 },
    { method: 'card', amount: 0 },
  ];
  loading = true;
  saving = false;
  errorMessage = '';
  successMessage = '';
  offlineCatalog = false;
  cashSession: CashSession | null = null;
  pendingSalesCount = 0;
  conflictingSalesCount = 0;
  localHistory: LocalSale[] = [];
  heldSales: HeldSaleDraft[] = [];
  private draftSaleId: string | null = null;
  private activeHeldSaleId: string | null = null;
  private heldDraftTimer?: ReturnType<typeof setTimeout>;
  private heldDraftWrite: Promise<void> = Promise.resolve();

  constructor() {
    void this.load();
    const onOnline = (): void => void this.load();
    window.addEventListener('online', onOnline);
    this.destroyRef.onDestroy(() => {
      window.removeEventListener('online', onOnline);
      if (this.heldDraftTimer) clearTimeout(this.heldDraftTimer);
      void this.persistActiveHeldDraft();
    });
  }

  async load(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    const branchId = this.auth.activeBranchId();
    if (!organizationId || !branchId) {
      this.loading = false;
      this.errorMessage = 'Selecciona una sucursal para iniciar una venta.';
      return;
    }
    this.loading = true;
    this.errorMessage = '';
    try {
      const sync = await this.sales.syncPending(organizationId, branchId);
      this.pendingSalesCount = sync.pending;
      this.localHistory = await this.sales.localSales(organizationId, branchId);
      this.heldSales = await this.sales.heldDrafts(organizationId, branchId);
      this.conflictingSalesCount = this.localHistory.filter((sale) => sale.status === 'conflict').length;
      this.cashSession = await this.cash.active(organizationId, branchId);
      const catalog = await this.sales.products(organizationId, branchId);
      this.products = catalog.products;
      this.offlineCatalog = catalog.offline;
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.loading = false;
    }
  }

  visibleProducts(): SaleProduct[] {
    const query = this.search.trim().toLocaleLowerCase('es-MX');
    return this.products.filter(
      (product) =>
        !query || [product.name, product.sku, product.barcode].join(' ').toLocaleLowerCase('es-MX').includes(query),
    );
  }

  addScannedProduct(): void {
    const code = this.search.trim().toLocaleLowerCase('es-MX');
    if (!code) return;
    const matches = this.products.filter((product) =>
      [product.barcode, product.sku].some((value) => value.trim().toLocaleLowerCase('es-MX') === code),
    );
    if (matches.length === 0) {
      const visible = this.visibleProducts();
      if (visible.length === 1) {
        this.errorMessage = '';
        this.add(visible[0]);
        this.search = '';
      }
      return;
    }
    if (matches.length !== 1) {
      if (matches.length > 1) this.errorMessage = 'El código coincide con más de un producto; corrige el catálogo.';
      return;
    }
    this.errorMessage = '';
    this.add(matches[0]);
    this.search = '';
  }

  @HostListener('window:keydown', ['$event'])
  handleKeyboardShortcut(event: KeyboardEvent): void {
    if (event.key !== 'F2') return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      target.closest('ion-input, ion-select, input, textarea, [contenteditable="true"]')
    )
      return;
    event.preventDefault();
    void this.productSearchInput?.setFocus();
  }

  add(product: SaleProduct): void {
    const line = this.cart.get(product.id);
    const unit = 10 ** -product.quantity_precision;
    this.cart.set(product.id, { product, quantity: Math.round(((line?.quantity ?? 0) + unit) * 1000) / 1000 });
    this.draftSaleId = crypto.randomUUID();
    this.syncReceived();
    this.scheduleHeldDraftSave();
  }

  changeQuantity(productId: string, quantity: number): void {
    const line = this.cart.get(productId);
    if (!line || !Number.isFinite(quantity)) return;
    if (quantity <= 0) this.cart.delete(productId);
    else line.quantity = Math.round(quantity * 1000) / 1000;
    this.draftSaleId = crypto.randomUUID();
    this.syncReceived();
    this.scheduleHeldDraftSave();
  }

  get lines(): CartLine[] {
    return [...this.cart.values()];
  }

  lineTotal(line: CartLine): number {
    const base = this.lineBaseTotal(line);
    return base + (line.product.tax_included_in_price ? 0 : this.lineTax(line, base));
  }

  lineBaseTotal(line: CartLine): number {
    const quantityMilli = Math.round(line.quantity * 1000);
    return Number((BigInt(quantityMilli) * BigInt(line.product.price_cents) + 500n) / 1000n);
  }

  lineTax(line: CartLine, base = this.lineBaseTotal(line)): number {
    const rate = line.product.tax_rate_basis_points;
    if (!rate) return 0;
    const denominator = BigInt(line.product.tax_included_in_price ? 10000 + rate : 10000);
    const numerator = BigInt(base) * BigInt(rate);
    return Number((numerator * 2n + denominator) / (denominator * 2n));
  }

  get taxCents(): number {
    return this.lines.reduce((sum, line) => sum + this.lineTax(line), 0);
  }

  get includedTaxCents(): number {
    return this.lines
      .filter((line) => line.product.tax_included_in_price)
      .reduce((sum, line) => sum + this.lineTax(line), 0);
  }

  get addedTaxCents(): number {
    return this.lines
      .filter((line) => !line.product.tax_included_in_price)
      .reduce((sum, line) => sum + this.lineTax(line), 0);
  }

  get totalCents(): number {
    return (
      this.lines.reduce((sum, line) => sum + this.lineBaseTotal(line), 0) +
      this.lines
        .filter((line) => !line.product.tax_included_in_price)
        .reduce((sum, line) => sum + this.lineTax(line), 0)
    );
  }

  get changeCents(): number {
    return this.paymentMethod === 'cash' ? Math.max(0, Math.round(this.received * 100) - this.totalCents) : 0;
  }

  setPaymentMethod(method: 'cash' | 'card' | 'transfer'): void {
    this.paymentMethod = method;
    this.syncReceived();
  }

  setSplitPaymentEnabled(enabled: boolean): void {
    this.splitPaymentEnabled = enabled;
    if (enabled) {
      this.splitPayments = [
        { method: 'cash', amount: this.totalCents / 100 },
        { method: 'card', amount: 0 },
      ];
    }
  }

  addSplitPayment(): void {
    if (this.splitPayments.length >= 3) return;
    const used = new Set(this.splitPayments.map((payment) => payment.method));
    const method = (['cash', 'card', 'transfer'] as const).find((candidate) => !used.has(candidate));
    if (method) this.splitPayments.push({ method, amount: 0 });
  }

  availablePaymentMethods(index: number): ('cash' | 'card' | 'transfer')[] {
    const methodsInOtherRows = new Set(
      this.splitPayments.filter((_, row) => row !== index).map((payment) => payment.method),
    );
    return this.paymentMethods.filter((method) => !methodsInOtherRows.has(method));
  }

  removeSplitPayment(index: number): void {
    if (this.splitPayments.length <= 2) return;
    this.splitPayments.splice(index, 1);
  }

  get splitPaymentTotalCents(): number {
    return this.splitPayments.reduce((sum, payment) => sum + Math.round(Number(payment.amount) * 100), 0);
  }

  get splitPaymentsValid(): boolean {
    return (
      this.splitPayments.length >= 2 &&
      this.splitPayments.length <= 3 &&
      new Set(this.splitPayments.map((payment) => payment.method)).size === this.splitPayments.length &&
      this.splitPayments.every(
        (payment) =>
          Number.isFinite(Number(payment.amount)) &&
          Number(payment.amount) > 0 &&
          Math.abs(Number(payment.amount) * 100 - Math.round(Number(payment.amount) * 100)) < 0.000001,
      ) &&
      this.splitPaymentTotalCents === this.totalCents
    );
  }

  paymentLabel(method: 'cash' | 'card' | 'transfer'): string {
    return method === 'cash' ? 'Efectivo' : method === 'card' ? 'Tarjeta' : 'Transferencia';
  }

  async finishSale(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    const branchId = this.auth.activeBranchId();
    if (!organizationId || !branchId || this.lines.length === 0) return;
    if (this.splitPaymentEnabled && !this.splitPaymentsValid) {
      this.errorMessage = 'Asigna importes positivos que sumen exactamente el total de la venta.';
      return;
    }
    if (this.splitPaymentEnabled && !navigator.onLine) {
      this.errorMessage = 'El pago dividido requiere conexión. Puedes cobrar con una sola forma de pago sin conexión.';
      return;
    }
    this.cashSession = navigator.onLine ? this.cashSession : this.cash.cached(organizationId, branchId);
    if (!this.cashSession) {
      this.errorMessage = 'Abre un turno de caja antes de registrar ventas.';
      return;
    }
    const receivedCents = this.paymentMethod === 'cash' ? Math.round(Number(this.received) * 100) : this.totalCents;
    if (receivedCents < this.totalCents) {
      this.errorMessage = 'El importe recibido no cubre el total.';
      return;
    }
    this.saving = true;
    this.errorMessage = '';
    try {
      await this.flushActiveHeldDraft();
      const receipt = await this.sales.complete(
        (this.draftSaleId ??= crypto.randomUUID()),
        organizationId,
        branchId,
        this.lines.map((line) => ({
          product_id: line.product.id,
          quantity_milli: Math.round(line.quantity * 1000),
          product: line.product,
          total_cents: this.lineTotal(line),
        })),
        this.paymentMethod,
        receivedCents,
        this.cashSession.id,
        this.splitPaymentEnabled
          ? (this.splitPayments.map((payment): SplitPaymentInput => ({
              method: payment.method,
              amount_cents: Math.round(Number(payment.amount) * 100),
            })) as SplitPaymentInput[])
          : undefined,
      );
      this.pendingSalesCount = (await this.sales.syncPending(organizationId, branchId)).pending;
      this.localHistory = await this.sales.localSales(organizationId, branchId);
      this.conflictingSalesCount = this.localHistory.filter((sale) => sale.status === 'conflict').length;
      this.successMessage = `${receipt.pending ? 'Venta guardada sin conexión' : 'Venta registrada'} · Total ${this.money(receipt.total_cents)}${receipt.tax_cents ? ` · Impuesto ${this.money(receipt.tax_cents)}` : ''}${receipt.change_cents ? ` · Cambio ${this.money(receipt.change_cents)}` : ''}`;
      if (this.activeHeldSaleId) {
        const activeId = this.activeHeldSaleId;
        this.activeHeldSaleId = null;
        try {
          await this.sales.deleteHeldDraft({ id: activeId, organization_id: organizationId, branch_id: branchId });
          this.heldSales = this.heldSales.filter((draft) => draft.id !== activeId);
        } catch {
          this.errorMessage = 'La venta se registró, pero no se pudo borrar su copia local en espera.';
        }
      }
      this.cart.clear();
      this.received = 0;
      this.draftSaleId = null;
      this.splitPaymentEnabled = false;
      this.paymentMethod = 'cash';
      this.splitPayments = [
        { method: 'cash', amount: 0 },
        { method: 'card', amount: 0 },
      ];
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  async holdSale(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    const branchId = this.auth.activeBranchId();
    if (!organizationId || !branchId || this.lines.length === 0 || this.saving) return;
    this.saving = true;
    this.errorMessage = '';
    try {
      await this.flushActiveHeldDraft();
      const id = this.activeHeldSaleId ?? crypto.randomUUID();
      await this.sales.saveHeldDraft(this.makeHeldDraft(organizationId, branchId, id));
      this.heldSales = await this.sales.heldDrafts(organizationId, branchId);
      this.cart.clear();
      this.received = 0;
      this.draftSaleId = null;
      this.activeHeldSaleId = null;
      this.splitPaymentEnabled = false;
      this.paymentMethod = 'cash';
      this.successMessage = 'Venta guardada en espera en este dispositivo.';
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  async restoreHeldSale(draft: HeldSaleDraft): Promise<void> {
    if (this.saving) return;
    const organizationId = this.auth.activeOrganizationId();
    const branchId = this.auth.activeBranchId();
    if (organizationId !== draft.organization_id || branchId !== draft.branch_id) {
      this.errorMessage = 'La venta en espera pertenece a otra sucursal.';
      return;
    }
    if (this.activeHeldSaleId === draft.id) return;
    this.saving = true;
    this.errorMessage = '';
    try {
      await this.flushActiveHeldDraft();
      const replacedCurrentCart = this.lines.length > 0;
      if (replacedCurrentCart) {
        const id = this.activeHeldSaleId ?? crypto.randomUUID();
        await this.sales.saveHeldDraft(this.makeHeldDraft(organizationId, branchId, id));
      }
      this.cart = new Map(
        draft.items.map((item) => [
          item.product_id,
          {
            product: {
              id: item.product_id,
              organization_id: draft.organization_id,
              name: item.product_name,
              sku: item.sku,
              barcode: item.barcode,
              unit: item.unit,
              quantity_precision: item.quantity_precision,
              price_cents: item.unit_price_cents,
              price_updated_at: item.price_updated_at,
              product_updated_at: item.product_updated_at,
              tax_id: item.tax_id,
              tax_rate_basis_points: item.tax_rate_basis_points,
              tax_included_in_price: item.tax_included_in_price,
              tax_updated_at: item.tax_updated_at,
              tax_link_updated_at: item.tax_link_updated_at,
            },
            quantity: item.quantity_milli / 1000,
          },
        ]),
      );
      this.heldSales = await this.sales.heldDrafts(organizationId, branchId);
      this.activeHeldSaleId = draft.id;
      this.draftSaleId = crypto.randomUUID();
      this.paymentMethod = 'cash';
      this.splitPaymentEnabled = false;
      this.received = 0;
      this.syncReceived();
      this.successMessage = replacedCurrentCart
        ? 'Venta recuperada; tu carrito anterior también quedó guardado en espera.'
        : 'Venta recuperada. Revisa los precios antes de cobrar.';
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  async discardHeldSale(draft: HeldSaleDraft): Promise<void> {
    if (
      this.saving ||
      !window.confirm(
        `¿Eliminar la venta en espera con ${draft.items.length} partidas? Esta acción no se puede deshacer.`,
      )
    )
      return;
    try {
      await this.flushActiveHeldDraft();
      await this.sales.deleteHeldDraft(draft);
      this.heldSales = this.heldSales.filter((item) => item.id !== draft.id);
      if (this.activeHeldSaleId === draft.id) this.activeHeldSaleId = null;
    } catch (error) {
      this.errorMessage = this.errorText(error);
    }
  }

  isHeldSaleActive(id: string): boolean {
    return this.activeHeldSaleId === id;
  }

  money(cents: number): string {
    return new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(cents / 100);
  }

  async goHome(): Promise<void> {
    await this.router.navigateByUrl('/home');
  }

  async goCash(): Promise<void> {
    await this.router.navigateByUrl('/cash');
  }

  async discardConflict(sale: LocalSale): Promise<void> {
    if (
      sale.status !== 'conflict' ||
      !window.confirm('¿Descartar este borrador local en conflicto? No se confirmó en el servidor.')
    )
      return;
    await this.sales.discardConflict(sale.sale_id);
    const organizationId = this.auth.activeOrganizationId();
    const branchId = this.auth.activeBranchId();
    if (organizationId && branchId) this.localHistory = await this.sales.localSales(organizationId, branchId);
    this.conflictingSalesCount = this.localHistory.filter((item) => item.status === 'conflict').length;
  }

  private syncReceived(): void {
    if (this.paymentMethod !== 'cash') this.received = this.totalCents / 100;
    else if (this.received < this.totalCents / 100) this.received = this.totalCents / 100;
  }

  private makeHeldDraft(organizationId: string, branchId: string, id: string = crypto.randomUUID()): HeldSaleDraft {
    return {
      id,
      organization_id: organizationId,
      branch_id: branchId,
      saved_at: new Date().toISOString(),
      estimated_total_cents: this.totalCents,
      items: this.lines.map(({ product, quantity }) => ({
        product_id: product.id,
        product_name: product.name,
        sku: product.sku,
        barcode: product.barcode,
        unit: product.unit,
        quantity_precision: product.quantity_precision,
        quantity_milli: Math.round(quantity * 1000),
        unit_price_cents: product.price_cents,
        price_updated_at: product.price_updated_at ?? '',
        product_updated_at: product.product_updated_at,
        tax_id: product.tax_id,
        tax_rate_basis_points: product.tax_rate_basis_points,
        tax_included_in_price: product.tax_included_in_price,
        tax_updated_at: product.tax_updated_at,
        tax_link_updated_at: product.tax_link_updated_at,
      })),
    };
  }

  private scheduleHeldDraftSave(): void {
    if (!this.activeHeldSaleId) return;
    if (this.heldDraftTimer) clearTimeout(this.heldDraftTimer);
    this.heldDraftTimer = setTimeout(() => void this.persistActiveHeldDraft(), 250);
  }

  private async persistActiveHeldDraft(): Promise<void> {
    const id = this.activeHeldSaleId;
    const organizationId = this.auth.activeOrganizationId();
    const branchId = this.auth.activeBranchId();
    if (!id || !organizationId || !branchId) return this.heldDraftWrite;
    const snapshot = this.lines.length ? this.makeHeldDraft(organizationId, branchId, id) : null;
    this.heldDraftWrite = this.heldDraftWrite
      .catch(() => undefined)
      .then(async () => {
        if (snapshot) {
          await this.sales.saveHeldDraft(snapshot);
          if (this.activeHeldSaleId === id) {
            this.heldSales = [snapshot, ...this.heldSales.filter((draft) => draft.id !== id)].sort((a, b) =>
              b.saved_at.localeCompare(a.saved_at),
            );
          }
        } else {
          await this.sales.deleteHeldDraft({ id, organization_id: organizationId, branch_id: branchId });
          if (this.activeHeldSaleId === id) {
            this.activeHeldSaleId = null;
            this.heldSales = this.heldSales.filter((draft) => draft.id !== id);
          }
        }
      })
      .catch((error: unknown) => {
        this.errorMessage = this.errorText(error);
      });
    return this.heldDraftWrite;
  }

  private async flushActiveHeldDraft(): Promise<void> {
    if (this.heldDraftTimer) {
      clearTimeout(this.heldDraftTimer);
      this.heldDraftTimer = undefined;
    }
    await this.persistActiveHeldDraft();
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : 'No se pudo completar la operación.';
  }
}
