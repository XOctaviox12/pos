import { DatePipe } from '@angular/common';
import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { IonButton, IonContent, IonHeader, IonInput, IonItem, IonTitle, IonToolbar } from '@ionic/angular';

import { AuthService } from '../../core/auth/auth.service';
import { SalesService } from '../sales/sales.service';

import { CashService, type CashMovement, type CashSession } from './cash.service';

@Component({
  selector: 'app-cash',
  templateUrl: './cash.page.html',
  styleUrl: './cash.page.scss',
  imports: [DatePipe, FormsModule, IonButton, IonContent, IonHeader, IonInput, IonItem, IonTitle, IonToolbar],
})
export class CashPage {
  readonly auth = inject(AuthService);
  private readonly service = inject(CashService);
  private readonly sales = inject(SalesService);
  private readonly router = inject(Router);
  session: CashSession | null = null;
  movements: CashMovement[] = [];
  salesCashCents = 0;
  unresolvedSales = 0;
  opening = 0;
  amount = 0;
  note = '';
  counted = 0;
  busy = false;
  offline = false;
  message = '';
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
    this.error = '';
    this.offline = !navigator.onLine;
    try {
      this.session = await this.service.active(org, branch);
      this.unresolvedSales = (await this.sales.localSales(org, branch)).filter(
        (sale) => sale.status !== 'synced',
      ).length;
      if (this.session) {
        this.movements = navigator.onLine ? await this.service.movements(this.session.id) : [];
        this.salesCashCents = navigator.onLine ? await this.service.cashSalesCents(this.session.id) : 0;
        this.counted = this.expectedCents;
      }
    } catch (e) {
      this.error = this.errorText(e);
    }
  }

  get expectedCents(): number {
    if (!this.session) return 0;
    return (
      Number(this.session.opening_cents) +
      this.salesCashCents +
      this.movements.reduce((sum, m) => sum + (m.movement_type === 'in' ? 1 : -1) * Number(m.amount_cents), 0)
    );
  }

  async open(): Promise<void> {
    const org = this.auth.activeOrganizationId();
    const branch = this.auth.activeBranchId();
    if (!org || !branch) return;
    await this.run(async () => {
      this.session = await this.service.open(org, branch, this.toCents(this.opening));
      this.message = 'Turno de caja abierto.';
    });
  }

  async addMovement(type: 'in' | 'out'): Promise<void> {
    if (!this.session) return;
    await this.run(async () => {
      await this.service.movement(this.session!, type, this.toCents(this.amount), this.note.trim());
      this.amount = 0;
      this.note = '';
      this.message = type === 'in' ? 'Entrada registrada.' : 'Retiro registrado.';
      await this.load();
    });
  }

  async close(): Promise<void> {
    if (!this.session) return;
    if (this.unresolvedSales > 0) {
      this.error = 'Sincroniza o resuelve las ventas locales pendientes antes de cerrar el turno.';
      return;
    }
    await this.run(async () => {
      const result = await this.service.close(this.session!, this.toCents(this.counted));
      this.message = `Turno cerrado. Esperado ${this.money(result.expected_cents)} · Diferencia ${this.money(result.difference_cents)}.`;
      this.session = null;
      this.movements = [];
      this.salesCashCents = 0;
      this.unresolvedSales = 0;
    });
  }

  async back(): Promise<void> {
    await this.router.navigateByUrl('/home');
  }
  money(cents: number): string {
    return new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(cents / 100);
  }
  toCents(value: number): number {
    return Math.round(Number(value) * 100);
  }
  private async run(action: () => Promise<void>): Promise<void> {
    this.busy = true;
    this.error = '';
    this.message = '';
    try {
      await action();
    } catch (e) {
      this.error = this.errorText(e);
    } finally {
      this.busy = false;
    }
  }
  private errorText(e: unknown): string {
    return e instanceof Error ? e.message : 'No se pudo completar la operación.';
  }
}
