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
  IonTextarea,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';

import { AuthService } from '../../core/auth/auth.service';

import { SalesHistoryService, type HistorySale, type ReturnableSaleItem } from './sales-history.service';

@Component({
  selector: 'app-sales-history',
  templateUrl: './sales-history.page.html',
  styleUrl: './sales-history.page.scss',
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
    IonTextarea,
    IonTitle,
    IonToolbar,
  ],
})
export class SalesHistoryPage {
  readonly auth = inject(AuthService);
  private readonly service = inject(SalesHistoryService);
  private readonly router = inject(Router);
  from = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
  to = new Date().toISOString().slice(0, 10);
  sales: HistorySale[] = [];
  printingSale: HistorySale | null = null;
  returningSale: HistorySale | null = null;
  returnableItems: ReturnableSaleItem[] = [];
  returnQuantities: Record<string, number> = {};
  returnReason = '';
  private returnRequestId = '';
  loading = false;
  error = '';
  notice = '';
  showPrinterSettings = false;
  printerMode: 'tcp' | 'share' = 'tcp';
  printerHost = '';
  printerPort = 9100;
  printerName = '';
  printerComputer = 'localhost';
  printerColumns: 32 | 48 = 48;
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
    if (this.from > this.to) {
      this.error = 'Revisa el rango de fechas.';
      return;
    }
    this.loading = true;
    this.error = '';
    try {
      const start = new Date(`${this.from}T00:00:00`).toISOString();
      const end = new Date(`${this.to}T00:00:00`);
      end.setDate(end.getDate() + 1);
      this.sales = await this.service.list(org, branch, start, end.toISOString());
    } catch (e) {
      this.error = e instanceof Error ? e.message : 'No se pudo cargar el historial.';
    } finally {
      this.loading = false;
    }
  }
  money(cents: number): string {
    return new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(cents / 100);
  }

  returnedTotal(sale: HistorySale): number {
    return sale.returns.reduce((total, item) => total + item.total_cents, 0);
  }

  saleStatus(status: string): string {
    return (
      {
        completed: 'Completada',
        partially_refunded: 'Devuelta parcialmente',
        refunded: 'Devuelta',
        voided: 'Cancelada',
      }[status] ?? status
    );
  }
  print(sale: HistorySale): void {
    const target = this.savedPrinterTarget();
    if (target && window.posBridge?.printReceipt) {
      void window.posBridge
        .printReceipt(
          {
            organization: this.auth.activeOrganization()?.name ?? 'Negocio',
            branch: this.auth.activeBranch()?.name ?? 'Sucursal',
            ...sale,
          },
          target,
          this.printerColumns,
        )
        .then(() => (this.notice = `Ticket enviado a la impresora · ${sale.id.slice(0, 8)}`))
        .catch((error: unknown) => {
          this.error = error instanceof Error ? error.message : 'No se pudo imprimir el ticket.';
        });
      return;
    }
    this.printingSale = sale;
    window.addEventListener('afterprint', () => this.clearPrint(), { once: true });
    setTimeout(() => window.print(), 0);
  }

  savePrinterSettings(): void {
    const org = this.auth.activeOrganizationId();
    const branch = this.auth.activeBranchId();
    if (!org || !branch) return;
    if (this.printerMode === 'tcp' && !this.printerHost.trim()) {
      this.error = 'Escribe la dirección de red de la impresora.';
      return;
    }
    if (this.printerMode === 'share' && !this.printerName.trim()) {
      this.error = 'Escribe el nombre compartido de la impresora.';
      return;
    }
    const port = Number(this.printerPort);
    if (this.printerMode === 'tcp' && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      this.error = 'El puerto debe estar entre 1 y 65535.';
      return;
    }
    const value = {
      mode: this.printerMode,
      host: this.printerHost.trim(),
      port,
      name: this.printerName.trim(),
      computer: this.printerComputer.trim() || 'localhost',
      columns: this.printerColumns,
    };
    localStorage.setItem(`pos.printer.${org}.${branch}`, JSON.stringify(value));
    this.error = '';
    this.notice = 'Configuración de impresora guardada en este dispositivo.';
    this.showPrinterSettings = false;
  }

  openPrinterSettings(): void {
    const org = this.auth.activeOrganizationId();
    const branch = this.auth.activeBranchId();
    if (org && branch) {
      const raw = localStorage.getItem(`pos.printer.${org}.${branch}`);
      if (raw) {
        try {
          const saved = JSON.parse(raw) as {
            mode?: string;
            host?: string;
            port?: number;
            name?: string;
            computer?: string;
            columns?: number;
          };
          this.printerMode = saved.mode === 'share' ? 'share' : 'tcp';
          this.printerHost = saved.host ?? '';
          this.printerPort = saved.port ?? 9100;
          this.printerName = saved.name ?? '';
          this.printerComputer = saved.computer ?? 'localhost';
          this.printerColumns = saved.columns === 32 ? 32 : 48;
        } catch {
          localStorage.removeItem(`pos.printer.${org}.${branch}`);
        }
      }
    }
    this.showPrinterSettings = !this.showPrinterSettings;
  }

  private savedPrinterTarget():
    { mode: 'tcp'; host: string; port: number } | { mode: 'share'; name: string; computer?: string } | null {
    const org = this.auth.activeOrganizationId();
    const branch = this.auth.activeBranchId();
    if (!org || !branch) return null;
    const raw = localStorage.getItem(`pos.printer.${org}.${branch}`);
    if (!raw) return null;
    try {
      const saved = JSON.parse(raw) as {
        mode?: string;
        host?: string;
        port?: number;
        name?: string;
        computer?: string;
        columns?: number;
      };
      this.printerColumns = saved.columns === 32 ? 32 : 48;
      if (saved.mode === 'tcp' && saved.host && saved.port) return { mode: 'tcp', host: saved.host, port: saved.port };
      if (saved.mode === 'share' && saved.name) return { mode: 'share', name: saved.name, computer: saved.computer };
    } catch {
      localStorage.removeItem(`pos.printer.${org}.${branch}`);
    }
    return null;
  }
  clearPrint(): void {
    this.printingSale = null;
  }

  get returnHistoryAvailable(): boolean {
    return this.service.returnSchemaAvailable;
  }

  async startReturn(sale: HistorySale): Promise<void> {
    if (!this.auth.can('sales.cancel') || !['completed', 'partially_refunded'].includes(sale.status)) return;
    const org = this.auth.activeOrganizationId();
    if (!org) return;
    this.error = '';
    try {
      this.returnableItems = await this.service.returnableItems(org, sale.id);
      this.returnQuantities = Object.fromEntries(this.returnableItems.map((item) => [item.id, 0]));
      this.returningSale = sale;
      this.returnReason = '';
      this.returnRequestId = crypto.randomUUID();
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'No se pudieron cargar las partidas para devolver.';
    }
  }

  refreshReturnRequest(): void {
    this.returnRequestId = crypto.randomUUID();
  }

  closeReturn(): void {
    this.returningSale = null;
    this.returnableItems = [];
    this.returnQuantities = {};
    this.returnReason = '';
    this.returnRequestId = '';
  }

  async submitReturn(): Promise<void> {
    const sale = this.returningSale;
    const org = this.auth.activeOrganizationId();
    const branch = this.auth.activeBranchId();
    if (!sale || !org || !branch) return;
    const items: { sale_item_id: string; quantity_milli: number }[] = [];
    for (const item of this.returnableItems) {
      const quantity = Number(this.returnQuantities[item.id] ?? 0);
      const quantityMilli = Math.round(quantity * 1000);
      if (
        !Number.isFinite(quantity) ||
        quantity < 0 ||
        Math.abs(quantity * 1000 - quantityMilli) > 0.000001 ||
        quantityMilli % 10 ** (3 - item.quantity_precision) !== 0 ||
        quantityMilli > item.remaining_quantity_milli
      ) {
        this.error = `La cantidad de ${item.product_name} supera el saldo o su precisión permitida.`;
        return;
      }
      if (quantityMilli > 0) items.push({ sale_item_id: item.id, quantity_milli: quantityMilli });
    }
    if (!items.length || this.returnReason.trim().length < 3) {
      this.error = 'Captura al menos una cantidad y un motivo de devolución (3 caracteres mínimo).';
      return;
    }
    this.loading = true;
    this.error = '';
    this.notice = '';
    try {
      const result = await this.service.returnItems(
        org,
        branch,
        sale.id,
        this.returnRequestId,
        this.returnReason,
        items,
      );
      const messages = [`Devolución registrada por ${this.money(result.amount_cents)}.`];
      if (result.cash_refund_cents) messages.push(`Efectivo de caja: ${this.money(result.cash_refund_cents)}.`);
      if (result.external_pending_cents)
        messages.push(
          `Pendiente de reembolso en terminal/transferencia: ${this.money(result.external_pending_cents)}.`,
        );
      this.notice = messages.join(' ');
      this.closeReturn();
      await this.load();
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'No se pudo registrar la devolución.';
    } finally {
      this.loading = false;
    }
  }

  async confirmExternalRefund(
    sale: HistorySale,
    saleReturn: HistorySale['returns'][number],
    method: 'card' | 'transfer',
  ): Promise<void> {
    const payment = saleReturn.payments.find((item) => item.method === method && item.external_status === 'pending');
    if (!payment) return;
    const reference =
      window
        .prompt(
          `Confirma el reembolso de ${this.money(payment.amount_cents)} en ${method}. Escribe la referencia de terminal o transferencia:`,
        )
        ?.trim() ?? '';
    if (!reference) return;
    const org = this.auth.activeOrganizationId();
    const branch = this.auth.activeBranchId();
    if (!org || !branch) return;
    this.loading = true;
    this.error = '';
    try {
      await this.service.confirmExternalRefund(org, branch, saleReturn.id, method, reference);
      this.notice = `Reembolso ${method} confirmado con referencia ${reference}.`;
      await this.load();
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'No se pudo confirmar el reembolso.';
    } finally {
      this.loading = false;
    }
  }

  async voidSale(sale: HistorySale): Promise<void> {
    if (sale.status !== 'completed' || !this.auth.can('sales.cancel')) return;
    const reason = window.prompt(`Motivo para cancelar la venta ${sale.id.slice(0, 8)}:`)?.trim() ?? '';
    if (reason.length < 3) {
      if (reason) this.error = 'El motivo debe tener al menos 3 caracteres.';
      return;
    }
    if (!window.confirm(`Se revertirá el inventario y el efectivo de ${this.money(sale.total_cents)}. ¿Continuar?`))
      return;
    const org = this.auth.activeOrganizationId();
    const branch = this.auth.activeBranchId();
    if (!org || !branch) return;
    this.loading = true;
    this.error = '';
    this.notice = '';
    try {
      await this.service.voidSale(org, branch, sale.id, reason);
      this.notice = `Venta ${sale.id.slice(0, 8)} cancelada y registrada en auditoría.`;
      await this.load();
    } catch (e) {
      this.error = e instanceof Error ? e.message : 'No se pudo cancelar la venta.';
    } finally {
      this.loading = false;
    }
  }

  async back(): Promise<void> {
    await this.router.navigateByUrl('/home');
  }
}
