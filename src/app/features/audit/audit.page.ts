import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import {
  IonButton,
  IonCard,
  IonCardContent,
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

import { AuditService } from './audit.service';
import type { AuditEntry, AuditFilters } from './audit.service';

@Component({
  selector: 'app-audit',
  templateUrl: './audit.page.html',
  styleUrl: './audit.page.scss',
  imports: [
    FormsModule,
    IonButton,
    IonCard,
    IonCardContent,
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
export class AuditPage {
  readonly auth = inject(AuthService);
  private readonly auditService = inject(AuditService);
  private readonly router = inject(Router);

  entries: AuditEntry[] = [];
  loading = true;
  loadingMore = false;
  errorMessage = '';
  readonly pageSize = 50;
  readonly auditActions = [
    'created',
    'updated',
    'removed',
    'soft_deleted',
    'set_pin',
    'sale.completed',
    'cash.opened',
    'cash.closed',
    'inventory.receive',
    'purchase.received',
  ];
  filter = { branchId: '', action: '', actorEmail: '', from: '', to: '' };

  private get filters(): AuditFilters {
    const from = this.filter.from ? new Date(`${this.filter.from}T00:00:00`).toISOString() : undefined;
    const toDate = this.filter.to ? new Date(`${this.filter.to}T00:00:00`) : null;
    if (toDate) toDate.setDate(toDate.getDate() + 1);
    return {
      branchId: this.filter.branchId,
      action: this.filter.action,
      actorEmail: this.filter.actorEmail,
      from,
      to: toDate?.toISOString(),
    };
  }

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    this.loading = true;
    this.errorMessage = '';
    try {
      if (this.filter.from && this.filter.to && this.filter.from > this.filter.to)
        throw new Error('El inicio debe ser anterior al fin del periodo.');
      this.entries = organizationId ? await this.auditService.list(organizationId, undefined, this.filters) : [];
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.loading = false;
    }
  }

  async loadMore(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    const lastEntry = this.entries.at(-1);
    if (!organizationId || !lastEntry || this.loadingMore) return;
    this.loadingMore = true;
    this.errorMessage = '';
    try {
      const next = await this.auditService.list(
        organizationId,
        {
          created_at: lastEntry.created_at,
          id: lastEntry.id,
        },
        this.filters,
      );
      this.entries = [...this.entries, ...next];
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.loadingMore = false;
    }
  }

  actionName(action: string): string {
    const names: Record<string, string> = {
      create: 'Creó',
      created: 'Creó',
      updated: 'Actualizó',
      removed: 'Retiró',
      soft_deleted: 'Desactivó',
      set_pin: 'Actualizó un PIN',
      platform_create_organization: 'Dio de alta',
      platform_set_status: 'Cambió el estado de',
    };
    return names[action] ?? action.replaceAll('_', ' ');
  }

  entityName(entity: string): string {
    const names: Record<string, string> = {
      organization: 'negocio',
      branches: 'sucursal',
      membership: 'acceso de usuario',
      user: 'usuario',
    };
    return names[entity] ?? entity.replaceAll('_', ' ');
  }

  detailsSummary(entry: AuditEntry): string {
    const details = entry.details ?? {};
    const parts: string[] = [];
    const name = details['name'];
    const email = details['email'];
    const role = details['role'];
    const businessType = details['business_type'];
    const status = details['status'];

    if (typeof name === 'string') parts.push(name);
    if (typeof email === 'string') parts.push(email);
    if (typeof role === 'string') parts.push(`Rol: ${role}`);
    if (typeof businessType === 'string') parts.push(`Giro: ${businessType}`);
    if (typeof status === 'string') parts.push(`Estado: ${status}`);
    return parts.join(' · ');
  }

  branchName(entry: AuditEntry): string {
    return entry.branch_id ? (entry.branch_name ?? 'Sucursal eliminada') : 'Todo el negocio';
  }

  formatDate(entry: AuditEntry): string {
    const timeZone = entry.branch_timezone ?? this.auth.activeBranch()?.timezone ?? 'America/Mexico_City';
    return new Intl.DateTimeFormat('es-MX', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone,
    }).format(new Date(entry.created_at));
  }

  async goHome(): Promise<void> {
    await this.router.navigateByUrl('/home');
  }

  exportCsv(): void {
    const rows = [
      ['Fecha', 'Actor', 'Sucursal', 'Acción', 'Entidad', 'ID', 'Detalles'],
      ...this.entries.map((entry) => [
        entry.created_at,
        entry.actor_email ?? '',
        this.branchName(entry),
        entry.action,
        entry.entity,
        entry.entity_id ?? '',
        this.detailsSummary(entry),
      ]),
    ];
    const csv = rows
      .map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(','))
      .join('\r\n');
    const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'bitacora-pos.csv';
    link.click();
    URL.revokeObjectURL(url);
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : 'No se pudo cargar la bitácora.';
  }
}
