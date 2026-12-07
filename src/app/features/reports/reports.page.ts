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

import { ReportsService, type SalesReport } from './reports.service';

@Component({
  selector: 'app-reports',
  templateUrl: './reports.page.html',
  styleUrl: './reports.page.scss',
  imports: [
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
export class ReportsPage {
  readonly auth = inject(AuthService);
  private readonly service = inject(ReportsService);
  private readonly router = inject(Router);
  from = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
  to = new Date().toISOString().slice(0, 10);
  branchScope: 'current' | 'accessible' = 'current';
  report: SalesReport | null = null;
  loading = false;
  error = '';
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
      this.error = 'La fecha inicial debe ser anterior a la fecha final.';
      return;
    }
    this.loading = true;
    this.error = '';
    try {
      const start = new Date(`${this.from}T00:00:00`).toISOString();
      const end = new Date(`${this.to}T00:00:00`);
      end.setDate(end.getDate() + 1);
      this.report = await this.service.sales(
        org,
        this.branchScope === 'accessible' ? null : branch,
        start,
        end.toISOString(),
      );
    } catch (e) {
      this.error = e instanceof Error ? e.message : 'No se pudo cargar el reporte.';
    } finally {
      this.loading = false;
    }
  }

  money(cents: number): string {
    return new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(cents / 100);
  }

  get grossMarginPercent(): number {
    if (!this.report?.costedNetSalesCents) return 0;
    return (this.report.grossProfitCents / this.report.costedNetSalesCents) * 100;
  }
  async back(): Promise<void> {
    await this.router.navigateByUrl('/home');
  }
  exportCsv(): void {
    if (!this.report) return;
    const rows = [
      ['Reporte de ventas', this.from, this.to],
      ['Ventas', String(this.report.saleCount)],
      ['Total cobrado MXN', (this.report.totalCents / 100).toFixed(2)],
      ['Ventas antes de impuestos MXN', (this.report.netSalesCents / 100).toFixed(2)],
      ['Impuestos MXN', (this.report.taxCents / 100).toFixed(2)],
      ['Costo de ventas costeado MXN', (this.report.costOfGoodsSoldCents / 100).toFixed(2)],
      ['Utilidad bruta de partidas costeadas MXN', (this.report.grossProfitCents / 100).toFixed(2)],
      ['Partidas sin snapshot de costo', String(this.report.uncostedLineCount)],
      ['Valor actual de inventario MXN', (this.report.inventoryValueCents / 100).toFixed(2)],
      ['Productos sin costo para valorar', String(this.report.unvaluedInventoryProducts)],
      [],
      ['Sucursal', 'Ventas', 'Total cobrado MXN', 'Venta antes de impuestos MXN'],
      ...this.report.branches.map((item) => [
        item.name,
        String(item.saleCount),
        (item.totalCents / 100).toFixed(2),
        (item.netSalesCents / 100).toFixed(2),
      ]),
      [],
      ['Medio de pago', 'Importe MXN'],
      ...this.report.payments.map((p) => [p.method, (p.amountCents / 100).toFixed(2)]),
      [],
      ['Producto', 'SKU', 'Cantidad', 'Importe MXN'],
      ...this.report.products.map((p) => [
        p.name,
        p.sku,
        (p.quantityMilli / 1000).toFixed(3),
        (p.totalCents / 100).toFixed(2),
      ]),
    ];
    const csv = rows
      .map((row) => row.map((cell) => `"${String(cell ?? '').replaceAll('"', '""')}"`).join(','))
      .join('\r\n');
    const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `ventas-${this.from}-${this.to}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }
}
