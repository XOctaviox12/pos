import { DatePipe } from '@angular/common';
import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import {
  IonButton,
  IonContent,
  IonHeader,
  IonInput,
  IonItem,
  IonSelect,
  IonSelectOption,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';

import { AuthService } from '../../core/auth/auth.service';

import {
  PurchasesService,
  type PurchaseOrder,
  type PurchaseOrderItem,
  type PurchaseProduct,
  type PurchaseReceipt,
  type Supplier,
} from './purchases.service';

interface PurchaseLine {
  product: PurchaseProduct;
  quantity: number;
  unitCost: number;
  movementId: string;
}

@Component({
  selector: 'app-purchases',
  templateUrl: './purchases.page.html',
  styleUrl: './purchases.page.scss',
  imports: [
    DatePipe,
    FormsModule,
    IonButton,
    IonContent,
    IonHeader,
    IonInput,
    IonItem,
    IonSelect,
    IonSelectOption,
    IonTitle,
    IonToolbar,
  ],
})
export class PurchasesPage {
  readonly auth = inject(AuthService);
  private readonly service = inject(PurchasesService);
  private readonly router = inject(Router);
  products: PurchaseProduct[] = [];
  receipts: PurchaseReceipt[] = [];
  orders: PurchaseOrder[] = [];
  receivingOrder: PurchaseOrder | null = null;
  receivingItems: PurchaseOrderItem[] = [];
  receiveQuantities: Record<string, number> = {};
  private receiveMovementIds: Record<string, string> = {};
  expectedDate = '';
  private orderReceiptId: string | null = null;
  private draftOrderId: string | null = null;
  suppliers: Supplier[] = [];
  lines: PurchaseLine[] = [];
  supplier = '';
  supplierId = '';
  supplierDraft: Supplier | null = null;
  showSuppliers = false;
  note = '';
  selectedProduct = '';
  private draftReceiptId: string | null = null;
  loading = false;
  error = '';
  message = '';
  get supplierCatalogAvailable(): boolean {
    return this.service.supplierSchemaAvailable;
  }
  get orderCatalogAvailable(): boolean {
    return this.service.orderSchemaAvailable;
  }
  constructor() {
    void this.load();
  }
  async load(): Promise<void> {
    const org = this.auth.activeOrganizationId();
    const branch = this.auth.activeBranchId();
    if (!org || !branch) {
      this.error = 'Selecciona una sucursal.';
      return;
    }
    try {
      [this.products, this.receipts, this.suppliers, this.orders] = await Promise.all([
        this.service.products(org, branch),
        this.service.recent(org, branch),
        this.service.suppliers(org),
        this.service.orders(org, branch),
      ]);
    } catch (e) {
      this.error = this.text(e);
    }
  }
  async saveOrder(): Promise<void> {
    const org = this.auth.activeOrganizationId();
    const branch = this.auth.activeBranchId();
    if (!org || !branch || !this.supplierId || !this.lines.length) return;
    this.loading = true;
    this.error = '';
    this.message = '';
    try {
      await this.service.saveOrder(
        (this.draftOrderId ??= crypto.randomUUID()),
        org,
        branch,
        this.supplierId,
        this.note,
        this.expectedDate || null,
        this.lines.map((line) => ({
          product_id: line.product.product_id,
          quantity_milli: Math.round(line.quantity * 1000),
          unit_cost_cents: Math.round(line.unitCost * 100),
        })),
      );
      this.message = 'Orden guardada como borrador.';
      this.draftOrderId = null;
      this.lines = [];
      this.note = '';
      this.expectedDate = '';
      await this.load();
    } catch (e) {
      this.error = this.text(e);
    } finally {
      this.loading = false;
    }
  }
  async editOrder(order: PurchaseOrder): Promise<void> {
    try {
      const items = await this.service.orderItems(order.id);
      this.draftOrderId = order.id;
      this.supplierId = order.supplier_id;
      this.supplier = this.suppliers.find((supplier) => supplier.id === order.supplier_id)?.name ?? order.supplier_name;
      this.note = order.note;
      this.expectedDate = order.expected_date ?? '';
      this.lines = items.map((item) => {
        const product = this.products.find((candidate) => candidate.product_id === item.product_id) ?? {
          product_id: item.product_id,
          name: item.product_name,
          unit: item.unit,
          quantity_precision: item.quantity_precision,
          on_hand_milli: 0,
        };
        return {
          product,
          quantity: item.quantity_ordered_milli / 1000,
          unitCost: item.unit_cost_cents / 100,
          movementId: crypto.randomUUID(),
        };
      });
      this.message = 'Borrador cargado. Guarda los cambios para actualizarlo.';
    } catch (e) {
      this.error = this.text(e);
    }
  }
  async submitOrder(order: PurchaseOrder): Promise<void> {
    const org = this.auth.activeOrganizationId();
    const branch = this.auth.activeBranchId();
    if (!org || !branch) return;
    this.loading = true;
    this.error = '';
    try {
      await this.service.submitOrder(order.id, org, branch);
      this.message = 'Orden enviada al proveedor.';
      await this.load();
    } catch (e) {
      this.error = this.text(e);
    } finally {
      this.loading = false;
    }
  }
  async openReceiving(order: PurchaseOrder): Promise<void> {
    try {
      this.receivingItems = await this.service.orderItems(order.id);
      this.receivingOrder = order;
      this.orderReceiptId = crypto.randomUUID();
      this.receiveQuantities = Object.fromEntries(this.receivingItems.map((item) => [item.product_id, 0]));
      this.receiveMovementIds = Object.fromEntries(
        this.receivingItems.map((item) => [item.product_id, crypto.randomUUID()]),
      );
    } catch (e) {
      this.error = this.text(e);
    }
  }
  async receiveOrder(): Promise<void> {
    const org = this.auth.activeOrganizationId();
    const branch = this.auth.activeBranchId();
    const order = this.receivingOrder;
    if (!org || !branch || !order) return;
    const lines = this.receivingItems
      .filter((i) => Number(this.receiveQuantities[i.product_id]) > 0)
      .map((i) => ({
        product_id: i.product_id,
        quantity_milli: Math.round(Number(this.receiveQuantities[i.product_id]) * 1000),
        unit_cost_cents: i.unit_cost_cents,
        movement_id: this.receiveMovementIds[i.product_id],
      }));
    if (!lines.length) {
      this.error = 'Captura al menos una cantidad recibida.';
      return;
    }
    this.loading = true;
    this.error = '';
    try {
      await this.service.receiveOrder(order.id, (this.orderReceiptId ??= crypto.randomUUID()), org, branch, lines);
      this.message = 'Recepción parcial registrada.';
      this.receivingOrder = null;
      this.orderReceiptId = null;
      await this.load();
    } catch (e) {
      this.error = this.text(e);
    } finally {
      this.loading = false;
    }
  }
  async cancelOrder(order: PurchaseOrder): Promise<void> {
    const reason = window.prompt('Motivo para cancelar la orden:');
    if (!reason?.trim()) return;
    const org = this.auth.activeOrganizationId();
    const branch = this.auth.activeBranchId();
    if (!org || !branch) return;
    this.loading = true;
    this.error = '';
    try {
      await this.service.cancelOrder(order.id, org, branch, reason);
      this.message = 'Orden cancelada; las recepciones anteriores se conservan.';
      await this.load();
    } catch (e) {
      this.error = this.text(e);
    } finally {
      this.loading = false;
    }
  }
  addLine(): void {
    const product = this.products.find((item) => item.product_id === this.selectedProduct);
    if (!product || this.lines.some((line) => line.product.product_id === product.product_id)) return;
    this.lines = [...this.lines, { product, quantity: 1, unitCost: 0, movementId: crypto.randomUUID() }];
    this.selectedProduct = '';
    this.resetDraft();
  }

  selectSupplier(id: string): void {
    this.supplierId = id;
    this.supplier = this.suppliers.find((item) => item.id === id)?.name ?? '';
    this.resetDraft();
  }

  editSupplier(supplier?: Supplier): void {
    const org = this.auth.activeOrganizationId();
    if (!org) return;
    this.supplierDraft = supplier
      ? { ...supplier }
      : { id: crypto.randomUUID(), organization_id: org, name: '', tax_id: '', phone: '', email: '', notes: '' };
  }

  async saveSupplier(): Promise<void> {
    const org = this.auth.activeOrganizationId();
    const branch = this.auth.activeBranchId();
    const draft = this.supplierDraft;
    if (!org || !branch || !draft || !draft.name.trim()) return;
    this.loading = true;
    this.error = '';
    try {
      const saved = await this.service.saveSupplier(branch, { ...draft, name: draft.name.trim() });
      this.suppliers = [...this.suppliers.filter((item) => item.id !== saved.id), saved].sort((a, b) =>
        a.name.localeCompare(b.name, 'es-MX'),
      );
      this.supplierDraft = null;
      this.selectSupplier(saved.id);
      this.message = 'Proveedor guardado.';
    } catch (e) {
      this.error = this.text(e);
    } finally {
      this.loading = false;
    }
  }

  async deactivateSupplier(supplier: Supplier): Promise<void> {
    const org = this.auth.activeOrganizationId();
    const branch = this.auth.activeBranchId();
    if (!org || !branch || !window.confirm(`¿Desactivar a ${supplier.name}?`)) return;
    this.loading = true;
    this.error = '';
    try {
      await this.service.deactivateSupplier(org, branch, supplier.id);
      this.suppliers = this.suppliers.filter((item) => item.id !== supplier.id);
      if (this.supplierId === supplier.id) this.selectSupplier('');
      this.message = 'Proveedor desactivado.';
    } catch (e) {
      this.error = this.text(e);
    } finally {
      this.loading = false;
    }
  }
  removeLine(productId: string): void {
    this.lines = this.lines.filter((line) => line.product.product_id !== productId);
    this.resetDraft();
  }

  resetDraft(): void {
    this.draftReceiptId = null;
    this.lines = this.lines.map((line) => ({ ...line, movementId: crypto.randomUUID() }));
  }
  get totalCents(): number {
    return this.lines.reduce((sum, line) => sum + Math.round(line.quantity * line.unitCost * 100), 0);
  }
  get canSubmit(): boolean {
    return (
      !this.loading &&
      !!this.supplier.trim() &&
      this.lines.length > 0 &&
      this.lines.every(
        (line) =>
          Number.isFinite(line.quantity) && line.quantity > 0 && Number.isFinite(line.unitCost) && line.unitCost >= 0,
      )
    );
  }
  async submit(): Promise<void> {
    const org = this.auth.activeOrganizationId();
    const branch = this.auth.activeBranchId();
    if (!org || !branch || !this.supplier.trim() || !this.lines.length) return;
    this.loading = true;
    this.error = '';
    this.message = '';
    try {
      const result = await this.service.receive(
        (this.draftReceiptId ??= crypto.randomUUID()),
        org,
        branch,
        this.supplier,
        this.note,
        this.lines.map((line) => ({
          product_id: line.product.product_id,
          quantity_milli: Math.round(line.quantity * 1000),
          unit_cost_cents: Math.round(line.unitCost * 100),
          movement_id: line.movementId,
        })),
      );
      this.message = `Recepción registrada · ${this.money(Number(result.total_cost_cents))}`;
      this.supplier = '';
      this.note = '';
      this.lines = [];
      this.draftReceiptId = null;
      await this.load();
    } catch (e) {
      this.error = this.text(e);
    } finally {
      this.loading = false;
    }
  }
  money(cents: number): string {
    return new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(cents / 100);
  }
  async back(): Promise<void> {
    await this.router.navigateByUrl('/home');
  }
  private text(e: unknown): string {
    return e instanceof Error ? e.message : 'No se pudo registrar la recepción.';
  }
}
