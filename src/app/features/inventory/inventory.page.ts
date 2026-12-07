import { Component, inject } from '@angular/core';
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

import { InventoryService } from './inventory.service';
import type {
  InventoryBranchOption,
  InventoryMovement,
  InventoryProduct,
  InventoryTransfer,
} from './inventory.service';

@Component({
  selector: 'app-inventory',
  templateUrl: './inventory.page.html',
  styleUrl: './inventory.page.scss',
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
export class InventoryPage {
  readonly auth = inject(AuthService);
  private readonly inventory = inject(InventoryService);
  private readonly router = inject(Router);

  products: InventoryProduct[] = [];
  movements: InventoryMovement[] = [];
  transferBranches: InventoryBranchOption[] = [];
  transfers: InventoryTransfer[] = [];
  transferFeatureAvailable = true;
  transferCart: { product: InventoryProduct; quantity: number }[] = [];
  receivingTransferId = '';
  receivedQuantities: Record<string, number> = {};
  discrepancyReasons: Record<string, string> = {};
  closeTransferShortages = false;
  private transferReceiptId = '';
  transferDestinationId = '';
  transferProductId = '';
  transferQuantity = 0;
  transferNote = '';
  showTransferForm = false;
  private transferDraftId = '';
  selected: InventoryProduct | null = null;
  search = '';
  loading = true;
  saving = false;
  movementType: 'receive' | 'waste' | 'adjustment' | 'count' = 'receive';
  quantity = 0;
  note = '';
  thresholdTarget: InventoryProduct | null = null;
  minimumInput: number | null = null;
  private movementId = '';
  errorMessage = '';
  successMessage = '';

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    const branchId = this.auth.activeBranchId();
    if (!organizationId || !branchId) {
      this.loading = false;
      this.errorMessage = 'Selecciona una sucursal para consultar existencias.';
      return;
    }
    this.loading = true;
    this.errorMessage = '';
    try {
      const [products, movements, transfers, branches] = await Promise.all([
        this.inventory.list(organizationId, branchId),
        this.inventory.recent(organizationId, branchId),
        this.inventory.transfers(organizationId, branchId),
        this.auth.can('inventory.manage', branchId)
          ? this.inventory.transferBranches(organizationId, branchId)
          : Promise.resolve([]),
      ]);
      this.products = products;
      this.movements = movements;
      this.transfers = transfers;
      this.transferBranches = branches;
      this.transferFeatureAvailable = this.inventory.transferSchemaAvailable;
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.loading = false;
    }
  }

  visibleProducts(): InventoryProduct[] {
    const query = this.search.trim().toLocaleLowerCase('es-MX');
    return this.products.filter(
      (product) => !query || `${product.name} ${product.sku}`.toLocaleLowerCase('es-MX').includes(query),
    );
  }

  lowStockProducts(): InventoryProduct[] {
    return this.products.filter((product) => product.is_low_stock);
  }

  editMinimum(product: InventoryProduct): void {
    this.thresholdTarget = product;
    this.minimumInput = product.minimum_quantity_milli === null ? null : product.minimum_quantity_milli / 1000;
    this.errorMessage = '';
    this.successMessage = '';
  }

  async saveMinimum(): Promise<void> {
    const product = this.thresholdTarget;
    const branchId = this.auth.activeBranchId();
    if (!product || !branchId) return;
    if (this.minimumInput !== null && (!Number.isFinite(this.minimumInput) || this.minimumInput < 0)) {
      this.errorMessage = 'El mínimo no puede ser negativo.';
      return;
    }
    const minimumMilli = this.minimumInput === null ? null : Math.round(Number(this.minimumInput) * 1000);
    if (minimumMilli !== null && minimumMilli % 10 ** (3 - product.quantity_precision) !== 0) {
      this.errorMessage = `La cantidad admite hasta ${product.quantity_precision} decimales.`;
      return;
    }
    this.saving = true;
    this.errorMessage = '';
    this.successMessage = '';
    try {
      await this.inventory.setMinimum(product, branchId, minimumMilli);
      this.thresholdTarget = null;
      this.successMessage = minimumMilli === null ? 'Alerta de mínimo eliminada.' : 'Mínimo y alerta guardados.';
      await this.load();
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  async toggleTracking(product: InventoryProduct): Promise<void> {
    const branchId = this.auth.activeBranchId();
    if (!branchId) return;
    this.saving = true;
    this.errorMessage = '';
    try {
      await this.inventory.setTracking(product, branchId, !product.track_inventory);
      this.successMessage = product.track_inventory
        ? 'Control de existencias desactivado.'
        : 'Control de existencias activado; inicia con un conteo o una entrada.';
      await this.load();
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  startMovement(product: InventoryProduct, type: 'receive' | 'waste' | 'adjustment' | 'count'): void {
    this.selected = product;
    this.movementId = crypto.randomUUID();
    this.movementType = type;
    this.quantity = type === 'count' ? product.on_hand_milli / 1000 : 0;
    this.note = '';
    this.errorMessage = '';
    this.successMessage = '';
  }

  async saveMovement(): Promise<void> {
    const product = this.selected;
    const branchId = this.auth.activeBranchId();
    if (!product || !branchId || !Number.isFinite(this.quantity)) return;
    const quantityMilli = Math.round(Number(this.quantity) * 1000);
    if (this.movementType === 'adjustment' && quantityMilli === 0) {
      this.errorMessage = 'El ajuste debe indicar una cantidad positiva o negativa.';
      return;
    }
    if (this.movementType !== 'adjustment' && quantityMilli <= 0) {
      this.errorMessage = 'Escribe una cantidad mayor que cero.';
      return;
    }
    this.saving = true;
    this.errorMessage = '';
    try {
      const result = await this.inventory.record(
        this.movementId,
        product,
        branchId,
        this.movementType,
        quantityMilli,
        this.note.trim(),
      );
      this.successMessage = `Movimiento guardado. Existencia: ${this.quantityLabel(result.on_hand_milli, product.quantity_precision)} ${product.unit}.`;
      this.selected = null;
      await this.load();
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  quantityLabel(milli: number, precision: number): string {
    return (milli / 1000).toFixed(precision);
  }

  productName(productId: string): string {
    return this.products.find((product) => product.id === productId)?.name ?? 'Producto';
  }

  productPrecision(productId: string): number {
    return this.products.find((product) => product.id === productId)?.quantity_precision ?? 3;
  }

  movementName(type: InventoryMovement['movement_type']): string {
    return {
      sale: 'Venta',
      receive: 'Entrada',
      waste: 'Merma',
      adjustment: 'Ajuste',
      count: 'Conteo',
      transfer_out: 'Traspaso enviado',
      transfer_in: 'Traspaso recibido',
      transfer_return: 'Traspaso devuelto',
    }[type];
  }

  startTransfer(): void {
    this.showTransferForm = true;
    this.transferDestinationId = '';
    this.transferProductId = '';
    this.transferQuantity = 0;
    this.transferNote = '';
    this.transferCart = [];
    this.transferDraftId = crypto.randomUUID();
    this.errorMessage = '';
    this.successMessage = '';
  }

  get transferableProducts(): InventoryProduct[] {
    return this.products.filter((product) => product.track_inventory && product.on_hand_milli > 0);
  }

  addTransferItem(): void {
    const product = this.products.find((item) => item.id === this.transferProductId);
    const quantity = Number(this.transferQuantity);
    if (!product || !Number.isFinite(quantity) || quantity <= 0) {
      this.errorMessage = 'Selecciona un producto y una cantidad mayor que cero.';
      return;
    }
    const quantityMilli = Math.round(quantity * 1000);
    if (
      Math.abs(quantity * 1000 - quantityMilli) > 0.000001 ||
      quantityMilli % 10 ** (3 - product.quantity_precision) !== 0
    ) {
      this.errorMessage = `La cantidad de ${product.name} admite hasta ${product.quantity_precision} decimales.`;
      return;
    }
    const current = this.transferCart.find((item) => item.product.id === product.id)?.quantity ?? 0;
    if (current + quantityMilli > product.on_hand_milli) {
      this.errorMessage = `No hay suficiente ${product.unit} de ${product.name} en esta sucursal.`;
      return;
    }
    const existing = this.transferCart.find((item) => item.product.id === product.id);
    if (existing) existing.quantity += quantityMilli;
    else this.transferCart.push({ product, quantity: quantityMilli });
    this.transferDraftId = crypto.randomUUID();
    this.transferProductId = '';
    this.transferQuantity = 0;
    this.errorMessage = '';
  }

  removeTransferItem(item: { product: InventoryProduct; quantity: number }): void {
    this.transferCart = this.transferCart.filter((line) => line !== item);
    this.transferDraftId = crypto.randomUUID();
  }

  transferProductStep(): number {
    const product = this.products.find((item) => item.id === this.transferProductId);
    return product ? 10 ** -product.quantity_precision : 1;
  }

  setTransferDestination(destinationId: string): void {
    this.transferDestinationId = destinationId;
    this.transferDraftId = crypto.randomUUID();
  }

  setTransferNote(note: string): void {
    this.transferNote = note;
    this.transferDraftId = crypto.randomUUID();
  }

  async saveTransfer(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    const sourceBranchId = this.auth.activeBranchId();
    if (!organizationId || !sourceBranchId || !this.transferDestinationId || !this.transferCart.length) {
      this.errorMessage = 'Selecciona sucursal destino y agrega al menos un producto.';
      return;
    }
    this.saving = true;
    this.errorMessage = '';
    try {
      await this.inventory.createTransfer(
        this.transferDraftId,
        organizationId,
        sourceBranchId,
        this.transferDestinationId,
        this.transferCart.map((item) => ({ product_id: item.product.id, quantity_milli: item.quantity })),
        this.transferNote.trim(),
      );
      this.showTransferForm = false;
      this.transferCart = [];
      this.successMessage = 'Traspaso enviado. El inventario salió de esta sucursal y queda pendiente de recepción.';
      await this.load();
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  async receiveTransfer(transfer: InventoryTransfer): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    if (!organizationId) return;
    const receivedItems: { product_id: string; quantity_milli: number; discrepancy_reason: string }[] = [];
    for (const item of transfer.items) {
      const quantity = Number(this.receivedQuantities[item.product_id]);
      if (!Number.isFinite(quantity) || quantity < 0) {
        this.errorMessage = `Captura una cantidad recibida válida para ${item.product_name}.`;
        return;
      }
      const quantityMilli = Math.round(quantity * 1000);
      const pendingMilli = this.transferPendingMilli(item);
      if (
        Math.abs(quantity * 1000 - quantityMilli) > 0.000001 ||
        quantityMilli % 10 ** (3 - item.quantity_precision) !== 0 ||
        quantityMilli > pendingMilli
      ) {
        this.errorMessage = `La cantidad recibida de ${item.product_name} debe respetar su precisión y no superar lo pendiente.`;
        return;
      }
      const reason = (this.discrepancyReasons[item.product_id] ?? '').trim();
      if (this.closeTransferShortages && quantityMilli < pendingMilli && reason.length < 3) {
        this.errorMessage = `Describe el faltante o daño de ${item.product_name}.`;
        return;
      }
      if (quantityMilli > 0 || (this.closeTransferShortages && pendingMilli > 0)) {
        receivedItems.push({
          product_id: item.product_id,
          quantity_milli: quantityMilli,
          discrepancy_reason: this.closeTransferShortages ? reason : '',
        });
      }
    }
    if (!receivedItems.length) {
      this.errorMessage = 'Captura al menos una cantidad recibida.';
      return;
    }
    this.saving = true;
    this.errorMessage = '';
    try {
      const result = await this.inventory.receiveTransfer(
        transfer.id,
        this.transferReceiptId,
        organizationId,
        receivedItems,
        this.closeTransferShortages,
      );
      this.receivingTransferId = '';
      this.receivedQuantities = {};
      this.discrepancyReasons = {};
      this.successMessage =
        result.status === 'partially_received'
          ? 'Entrega parcial registrada; el traspaso conserva el saldo pendiente.'
          : result.status === 'received_with_difference'
            ? 'Traspaso cerrado con diferencias documentadas.'
            : 'Traspaso recibido por completo.';
      await this.load();
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  async cancelTransfer(transfer: InventoryTransfer): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    if (!organizationId) return;
    const reason = window.prompt('Motivo para cancelar y devolver el stock a la sucursal origen:')?.trim() ?? '';
    if (reason.length < 3) return;
    this.saving = true;
    try {
      await this.inventory.cancelTransfer(transfer.id, organizationId, reason);
      this.successMessage = 'Traspaso cancelado y cantidades devueltas al inventario de origen.';
      await this.load();
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  transferBranchName(branchId: string): string {
    if (branchId === this.auth.activeBranchId()) return this.auth.activeBranch()?.name ?? 'Sucursal actual';
    return this.transferBranches.find((branch) => branch.id === branchId)?.name ?? 'Otra sucursal';
  }

  canReceiveTransfer(transfer: InventoryTransfer): boolean {
    return (
      (transfer.status === 'in_transit' || transfer.status === 'partially_received') &&
      transfer.destination_branch_id === this.auth.activeBranchId() &&
      this.auth.can('inventory.manage', transfer.destination_branch_id)
    );
  }

  startReceivingTransfer(transfer: InventoryTransfer): void {
    this.receivingTransferId = transfer.id;
    this.receivedQuantities = Object.fromEntries(
      transfer.items.map((item) => [item.product_id, this.transferPendingMilli(item) / 1000]),
    );
    this.discrepancyReasons = Object.fromEntries(transfer.items.map((item) => [item.product_id, '']));
    this.closeTransferShortages = false;
    this.transferReceiptId = crypto.randomUUID();
    this.errorMessage = '';
  }

  cancelReceivingTransfer(): void {
    this.receivingTransferId = '';
    this.receivedQuantities = {};
    this.discrepancyReasons = {};
    this.closeTransferShortages = false;
    this.transferReceiptId = '';
  }

  receiptHasDifference(item: InventoryTransfer['items'][number]): boolean {
    return Math.round(Number(this.receivedQuantities[item.product_id]) * 1000) < this.transferPendingMilli(item);
  }

  transferPendingMilli(item: InventoryTransfer['items'][number]): number {
    if (item.discrepancy_reason) return 0;
    return Math.max(0, item.quantity_milli - (item.received_quantity_milli ?? 0));
  }

  receiptStep(item: InventoryTransfer['items'][number]): number {
    return 10 ** -item.quantity_precision;
  }

  refreshTransferReceipt(): void {
    this.transferReceiptId = crypto.randomUUID();
  }

  canCancelTransfer(transfer: InventoryTransfer): boolean {
    return (
      (transfer.status === 'in_transit' || transfer.status === 'partially_received') &&
      transfer.source_branch_id === this.auth.activeBranchId() &&
      this.auth.can('inventory.manage', transfer.source_branch_id)
    );
  }

  transferStatus(status: InventoryTransfer['status']): string {
    return {
      in_transit: 'En tránsito',
      partially_received: 'Recibida parcialmente',
      received: 'Recibida',
      received_with_difference: 'Recibida con diferencias',
      cancelled: 'Cancelada',
    }[status];
  }

  transferQuantityLabel(quantityMilli: number, precision: number): string {
    return (quantityMilli / 1000).toFixed(precision);
  }

  money(cents: number): string {
    return new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(cents / 100);
  }

  movementTime(value: string): string {
    return new Date(value).toLocaleString('es-MX');
  }

  async goHome(): Promise<void> {
    await this.router.navigateByUrl('/home');
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : 'No se pudo completar el movimiento.';
  }
}
