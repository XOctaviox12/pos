import { CommonModule, CurrencyPipe, DatePipe } from '@angular/common';
import { Component, DestroyRef, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { IonButton, IonContent, IonHeader, IonTitle, IonToolbar } from '@ionic/angular';

import { AuthService } from '../../core/auth/auth.service';
import { CashService } from '../cash/cash.service';

import { OrdersService } from './orders.service';
import type {
  BranchOrder,
  OrderEvent,
  OrderLine,
  OrderProduct,
  OrderSplitPayment,
  OrderStatus,
  OrderType,
} from './orders.service';

@Component({
  selector: 'app-orders',
  templateUrl: './orders.page.html',
  styleUrl: './orders.page.scss',
  imports: [CommonModule, FormsModule, CurrencyPipe, DatePipe, IonButton, IonContent, IonHeader, IonTitle, IonToolbar],
})
export class OrdersPage {
  readonly auth = inject(AuthService);
  private readonly ordersService = inject(OrdersService);
  private readonly cashService = inject(CashService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  kitchenOnly = this.router.url.startsWith('/kitchen');
  products: OrderProduct[] = [];
  orders: BranchOrder[] = [];
  cart: { product: OrderProduct; quantity: number; note: string }[] = [];
  editingOrder: BranchOrder | null = null;
  selectedProductId = '';
  productSearch = '';
  orderType: OrderType = 'dine_in';
  tableLabel = '';
  customerName = '';
  notes = '';
  loading = false;
  saving = false;
  message = '';
  error = '';
  checkoutOrderId = '';
  paymentMethod: 'cash' | 'card' | 'transfer' = 'cash';
  amountReceived = 0;
  splitPaymentEnabled = false;
  splitPayments: { method: 'cash' | 'card' | 'transfer'; amount: number }[] = [
    { method: 'cash', amount: 0 },
    { method: 'card', amount: 0 },
  ];
  readonly paymentMethods = ['cash', 'card', 'transfer'] as const;
  expandedHistoryId = '';
  orderEvents: OrderEvent[] = [];
  historyLoading = false;
  orderSearch = '';
  orderStatusFilter: 'all' | OrderStatus = 'all';
  readonly pageSize = 50;
  orderPage = 0;
  totalOrders = 0;
  private refreshTimer?: ReturnType<typeof setInterval>;
  private filterTimer?: ReturnType<typeof setTimeout>;
  private loadSequence = 0;

  constructor() {
    this.kitchenOnly = this.route.snapshot.data['kitchenOnly'] === true;
    void this.load();
    if (this.kitchenOnly) {
      this.refreshTimer = setInterval(() => {
        if (!this.loading) void this.load(false);
      }, 15000);
    }
    this.destroyRef.onDestroy(() => {
      if (this.refreshTimer) clearInterval(this.refreshTimer);
      if (this.filterTimer) clearTimeout(this.filterTimer);
    });
  }

  get activeProducts(): OrderProduct[] {
    const query = this.productSearch.trim().toLocaleLowerCase('es-MX');
    return this.products.filter(
      (product) => !query || `${product.name} ${product.sku}`.toLocaleLowerCase('es-MX').includes(query),
    );
  }

  get cartTotal(): number {
    return (
      this.cart.reduce(
        (total, item) => total + this.productTotalCents(item.product, Math.round(item.quantity * 1000)),
        0,
      ) / 100
    );
  }

  get visibleOrders(): BranchOrder[] {
    return this.orders;
  }

  get totalPages(): number {
    return Math.max(1, Math.ceil(this.totalOrders / this.pageSize));
  }

  updateOrderFilters(): void {
    this.orderPage = 0;
    if (this.filterTimer) clearTimeout(this.filterTimer);
    this.filterTimer = setTimeout(() => void this.load(), 300);
  }

  changeOrderPage(delta: number): void {
    const next = this.orderPage + delta;
    if (next < 0 || next >= this.totalPages) return;
    this.orderPage = next;
    void this.load();
  }

  quantityIsValid(item: { product: OrderProduct; quantity: number }): boolean {
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) return false;
    const scale = 10 ** item.product.quantity_precision;
    return Math.abs(item.quantity * scale - Math.round(item.quantity * scale)) < 0.000001;
  }

  canCancel(order: BranchOrder): boolean {
    return (
      order.payment_status !== 'paid' &&
      this.auth.can('orders.cancel', order.branch_id) &&
      ['submitted', 'preparing', 'ready'].includes(order.status)
    );
  }

  canEditOrder(order: BranchOrder): boolean {
    if (this.editingOrder) return false;
    const isManager = this.auth
      .memberships()
      .some(
        (membership) =>
          membership.organization_id === order.organization_id &&
          (membership.branch_id === null || membership.branch_id === order.branch_id) &&
          ['owner', 'admin', 'manager'].includes(membership.role),
      );
    return (
      order.status === 'submitted' &&
      order.payment_status === 'unpaid' &&
      this.auth.can('orders.take', order.branch_id) &&
      (order.created_by === this.auth.user()?.id || isManager)
    );
  }

  async load(showSpinner = true): Promise<void> {
    const sequence = ++this.loadSequence;
    const organizationId = this.auth.activeOrganizationId();
    const branchId = this.auth.activeBranchId();
    if (!organizationId || !branchId) return;
    if (showSpinner) this.loading = true;
    this.error = '';
    try {
      const [orderPage, products] = await Promise.all([
        this.ordersService.list(organizationId, branchId, {
          query: this.orderSearch.trim(),
          status: this.kitchenOnly ? 'active' : this.orderStatusFilter,
          limit: this.pageSize,
          offset: this.orderPage * this.pageSize,
        }),
        this.kitchenOnly ? Promise.resolve(this.products) : this.ordersService.products(organizationId, branchId),
      ]);
      if (sequence !== this.loadSequence) return;
      this.orders = orderPage.orders;
      this.totalOrders = orderPage.totalCount;
      this.products = products;
    } catch (error) {
      if (sequence !== this.loadSequence) return;
      this.error = this.messageFor(error);
    } finally {
      if (sequence === this.loadSequence) this.loading = false;
    }
  }

  addProduct(): void {
    const product = this.products.find((item) => item.id === this.selectedProductId);
    if (!product) return;
    const existing = this.cart.find((item) => item.product.id === product.id);
    if (existing) existing.quantity += 1;
    else this.cart.push({ product, quantity: 1, note: '' });
    this.selectedProductId = '';
  }

  removeItem(item: { product: OrderProduct; quantity: number; note: string }): void {
    this.cart = this.cart.filter((line) => line !== item);
  }

  async submit(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    const branchId = this.auth.activeBranchId();
    if (!organizationId || !branchId || !this.cart.length) return;
    this.error = '';
    this.message = '';
    this.saving = true;
    try {
      if (this.editingOrder) {
        const reason = window.prompt('Motivo del cambio en la comanda (mínimo 3 caracteres):')?.trim() ?? '';
        if (reason.length < 3) throw new Error('El cambio requiere un motivo de al menos 3 caracteres.');
        await this.ordersService.edit(
          this.editingOrder,
          this.orderType,
          this.tableLabel,
          this.customerName,
          this.notes,
          reason,
          this.cart,
        );
      } else {
        await this.ordersService.create(
          crypto.randomUUID(),
          organizationId,
          branchId,
          this.orderType,
          this.tableLabel,
          this.customerName,
          this.notes,
          this.cart,
        );
      }
      const wasEditing = this.editingOrder !== null;
      this.editingOrder = null;
      this.cart = [];
      this.tableLabel = '';
      this.customerName = '';
      this.notes = '';
      this.message = wasEditing
        ? 'Cambios guardados con motivo e historial antes/después.'
        : 'Comanda enviada a cocina y guardada en el historial.';
      await this.load(false);
    } catch (error) {
      const message = this.messageFor(error);
      if (this.editingOrder) await this.load(false);
      this.error = message;
    } finally {
      this.saving = false;
    }
  }

  startEditing(order: BranchOrder): void {
    if (!this.canEditOrder(order)) return;
    const productsById = new Map(this.products.map((product) => [product.id, product]));
    this.cart = order.items.map((line) => ({
      product: productsById.get(line.product_id) ?? {
        id: line.product_id,
        name: line.product_name,
        sku: line.sku,
        unit: line.unit,
        quantity_precision: line.quantity_precision,
        price_cents: line.unit_price_cents,
        product_updated_at: line.product_updated_at,
        price_updated_at: line.price_updated_at,
        tax_id: line.tax_id,
        tax_rate_basis_points: line.tax_rate_basis_points,
        tax_included_in_price: line.tax_included_in_price,
        tax_updated_at: line.tax_updated_at,
        tax_link_updated_at: line.tax_link_updated_at,
      },
      quantity: line.quantity_milli / 1000,
      note: line.note,
    }));
    this.editingOrder = order;
    this.orderType = order.order_type;
    this.tableLabel = order.table_label;
    this.customerName = order.customer_name;
    this.notes = order.notes;
    this.message = '';
    this.error = '';
    document.querySelector('.composer')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  cancelEditing(): void {
    this.editingOrder = null;
    this.cart = [];
    this.tableLabel = '';
    this.customerName = '';
    this.notes = '';
  }

  async advance(order: BranchOrder): Promise<void> {
    const next: Partial<Record<OrderStatus, OrderStatus>> = {
      submitted: 'preparing',
      preparing: 'ready',
      ready: 'served',
    };
    const status = next[order.status];
    if (!status) return;
    await this.change(order, status);
  }

  async cancel(order: BranchOrder): Promise<void> {
    if (!this.canCancel(order)) return;
    const reason = window.prompt(`Motivo para cancelar la comanda ${this.orderLabel(order)} (mínimo 3 caracteres):`);
    if (reason === null) return;
    if (reason.trim().length < 3) {
      this.error = 'Escribe un motivo de al menos 3 caracteres.';
      return;
    }
    await this.change(order, 'cancelled', reason.trim());
  }

  statusLabel(status: OrderStatus): string {
    return {
      submitted: 'Nueva',
      preparing: 'En preparación',
      ready: 'Lista',
      served: 'Entregada',
      cancelled: 'Cancelada',
      paid: 'Pagada',
    }[status];
  }

  orderLabel(order: BranchOrder): string {
    return order.table_label || order.customer_name || order.order_type;
  }

  lineTotal(item: OrderLine): number {
    return this.productTotalCents(item, item.quantity_milli) / 100;
  }

  orderTotal(order: BranchOrder): number {
    return order.items.reduce((sum, item) => sum + this.productTotalCents(item, item.quantity_milli), 0) / 100;
  }

  startCheckout(order: BranchOrder): void {
    if (this.kitchenOnly || order.payment_status !== 'unpaid' || !this.auth.can('sales.create', order.branch_id))
      return;
    this.checkoutOrderId = order.id;
    this.paymentMethod = 'cash';
    this.amountReceived = this.orderTotal(order);
    this.splitPaymentEnabled = false;
    this.splitPayments = [
      { method: 'cash', amount: this.orderTotal(order) },
      { method: 'card', amount: 0 },
    ];
    this.error = '';
  }

  cancelCheckout(): void {
    this.checkoutOrderId = '';
    this.splitPaymentEnabled = false;
  }

  setSplitPaymentEnabled(enabled: boolean, order: BranchOrder): void {
    this.splitPaymentEnabled = enabled;
    if (enabled) {
      this.splitPayments = [
        { method: 'cash', amount: this.orderTotal(order) },
        { method: 'card', amount: 0 },
      ];
    }
  }

  addSplitPayment(): void {
    if (this.splitPayments.length >= 3) return;
    const used = new Set(this.splitPayments.map((payment) => payment.method));
    const method = this.paymentMethods.find((candidate) => !used.has(candidate));
    if (method) this.splitPayments.push({ method, amount: 0 });
  }

  removeSplitPayment(index: number): void {
    if (this.splitPayments.length > 2) this.splitPayments.splice(index, 1);
  }

  availablePaymentMethods(index: number): ('cash' | 'card' | 'transfer')[] {
    const usedElsewhere = new Set(
      this.splitPayments.filter((_, row) => row !== index).map((payment) => payment.method),
    );
    return this.paymentMethods.filter((method) => !usedElsewhere.has(method));
  }

  paymentLabel(method: 'cash' | 'card' | 'transfer'): string {
    return method === 'cash' ? 'Efectivo' : method === 'card' ? 'Tarjeta' : 'Transferencia';
  }

  splitPaymentTotalCents(): number {
    return this.splitPayments.reduce((sum, payment) => sum + Math.round(Number(payment.amount) * 100), 0);
  }

  splitPaymentsAreValid(order: BranchOrder): boolean {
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
      this.splitPaymentTotalCents() === this.orderTotalCents(order)
    );
  }

  async checkout(order: BranchOrder): Promise<void> {
    if (!navigator.onLine) {
      this.error = 'El cobro de comandas requiere conexión; la comanda sigue guardada.';
      return;
    }
    if (this.splitPaymentEnabled && !this.splitPaymentsAreValid(order)) {
      this.error = 'Asigna importes positivos que sumen exactamente el total de la comanda.';
      return;
    }
    this.saving = true;
    this.error = '';
    this.message = '';
    try {
      const session = await this.cashService.active(order.organization_id, order.branch_id);
      if (!session) throw new Error('Abre un turno de caja antes de cobrar esta comanda.');
      const receipt = this.splitPaymentEnabled
        ? await this.ordersService.checkoutSplit(
            order,
            session.id,
            this.splitPayments.map((payment): OrderSplitPayment => ({
              method: payment.method,
              amount_cents: Math.round(Number(payment.amount) * 100),
            })),
          )
        : await this.ordersService.checkout(
            order,
            session.id,
            this.paymentMethod,
            this.paymentMethod === 'cash' ? Math.round(this.amountReceived * 100) : this.orderTotalCents(order),
          );
      this.checkoutOrderId = '';
      this.message = `Venta ${receipt.sale_id.slice(0, 8).toUpperCase()} registrada por ${this.formatMoney(receipt.total_cents)}. El inventario y la caja quedaron actualizados.`;
      await this.load(false);
    } catch (error) {
      this.error = this.messageFor(error);
      await this.load(false);
    } finally {
      this.saving = false;
    }
  }

  async toggleHistory(order: BranchOrder): Promise<void> {
    if (this.expandedHistoryId === order.id) {
      this.expandedHistoryId = '';
      return;
    }
    this.expandedHistoryId = order.id;
    this.historyLoading = true;
    try {
      this.orderEvents = await this.ordersService.events(order);
    } catch (error) {
      this.error = this.messageFor(error);
      this.expandedHistoryId = '';
    } finally {
      this.historyLoading = false;
    }
  }

  eventLabel(eventType: string): string {
    return eventType.replace(/^order\./, '').replaceAll('_', ' ');
  }

  orderTotalCents(order: BranchOrder): number {
    return order.items.reduce((sum, item) => sum + this.productTotalCents(item, item.quantity_milli), 0);
  }

  paymentAmountIsValid(order: BranchOrder): boolean {
    if (this.splitPaymentEnabled) return this.splitPaymentsAreValid(order);
    return (
      this.paymentMethod !== 'cash' ||
      (Number.isFinite(this.amountReceived) && this.amountReceived >= this.orderTotalCents(order) / 100)
    );
  }

  private productTotalCents(
    product: Pick<OrderProduct, 'price_cents' | 'tax_rate_basis_points' | 'tax_included_in_price'> | OrderLine,
    quantityMilli: number,
  ): number {
    const priceCents = 'price_cents' in product ? product.price_cents : product.unit_price_cents;
    const base = (BigInt(quantityMilli) * BigInt(priceCents) + 500n) / 1000n;
    if (!product.tax_rate_basis_points || product.tax_included_in_price) return Number(base);
    const rate = BigInt(product.tax_rate_basis_points);
    const tax = (base * rate * 2n + 10000n) / 20000n;
    return Number(base + tax);
  }

  private formatMoney(cents: number): string {
    return new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(cents / 100);
  }

  async back(): Promise<void> {
    await this.router.navigateByUrl('/home');
  }

  private async change(order: BranchOrder, status: OrderStatus, reason = ''): Promise<void> {
    this.error = '';
    this.message = '';
    try {
      await this.ordersService.changeStatus(order, status, reason);
      this.message =
        status === 'cancelled'
          ? 'Comanda cancelada; el cambio quedó en la bitácora.'
          : `Comanda actualizada: ${this.statusLabel(status)}.`;
      await this.load(false);
    } catch (error) {
      this.error = this.messageFor(error);
    }
  }

  private messageFor(error: unknown): string {
    return error instanceof Error ? error.message : 'No se pudo completar la operación. Revisa tu conexión y permisos.';
  }
}
