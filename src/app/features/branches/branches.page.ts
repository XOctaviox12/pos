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
  IonLabel,
  IonSelect,
  IonSelectOption,
  IonTextarea,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';

import { AuthService } from '../../core/auth/auth.service';

import { BranchesService } from './branches.service';
import { BRANCH_MODULE_OPTIONS } from './branches.service';
import type { BranchFormValue, BranchRecord, BusinessType } from './branches.service';

@Component({
  selector: 'app-branches',
  templateUrl: './branches.page.html',
  styleUrl: './branches.page.scss',
  imports: [
    FormsModule,
    IonButton,
    IonCard,
    IonCardContent,
    IonContent,
    IonHeader,
    IonInput,
    IonLabel,
    IonSelect,
    IonSelectOption,
    IonTextarea,
    IonTitle,
    IonToolbar,
  ],
})
export class BranchesPage {
  readonly auth = inject(AuthService);
  private readonly branchesService = inject(BranchesService);
  private readonly router = inject(Router);

  businessTypes: BusinessType[] = [];
  readonly moduleOptions = BRANCH_MODULE_OPTIONS;
  branches: BranchRecord[] = [];
  editingBranchId: string | null = null;
  cloningBranchId: string | null = null;
  showForm = false;
  loading = true;
  saving = false;
  errorMessage = '';
  successMessage = '';

  form: BranchFormValue = this.emptyForm();

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    this.loading = true;
    this.errorMessage = '';
    try {
      this.businessTypes = await this.branchesService.listBusinessTypes();
      const organizationId = this.auth.activeOrganizationId();
      this.branches = organizationId ? await this.branchesService.listBranches(organizationId) : [];
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.loading = false;
    }
  }

  startCreate(): void {
    this.editingBranchId = null;
    this.form = this.emptyForm();
    this.errorMessage = '';
    this.successMessage = '';
    this.showForm = true;
  }

  startEdit(branch: BranchRecord): void {
    const settings = branch.settings ?? {};
    this.editingBranchId = branch.id;
    this.form = {
      name: branch.name,
      businessType: branch.business_type,
      modules: [...branch.modules],
      timezone: branch.timezone,
      address: this.settingString(settings, 'address'),
      phone: this.settingString(settings, 'phone'),
      taxRatePercent: Number(settings['tax_rate_basis_points'] ?? 1600) / 100,
      openingHours: this.settingString(settings, 'opening_hours'),
      receiptHeader: this.settingString(settings, 'receipt_header'),
      receiptFooter: this.settingString(settings, 'receipt_footer'),
    };
    this.errorMessage = '';
    this.successMessage = '';
    this.showForm = true;
  }

  cancelForm(): void {
    this.showForm = false;
    this.errorMessage = '';
  }

  businessTypeChanged(): void {
    const type = this.businessTypes.find((item) => item.key === this.form.businessType);
    if (type) this.form.modules = [...type.default_modules];
  }

  toggleModule(moduleKey: string, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.form.modules = checked
      ? [...new Set([...this.form.modules, moduleKey])]
      : this.form.modules.filter((module) => module !== moduleKey);
  }

  async submit(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    if (!organizationId) {
      this.errorMessage = 'Selecciona un negocio antes de guardar.';
      return;
    }
    if (!this.form.name.trim()) {
      this.errorMessage = 'Escribe el nombre de la sucursal.';
      return;
    }
    if (
      !Number.isFinite(Number(this.form.taxRatePercent)) ||
      this.form.taxRatePercent < 0 ||
      this.form.taxRatePercent > 100
    ) {
      this.errorMessage = 'El IVA debe ser un porcentaje entre 0 y 100.';
      return;
    }

    this.saving = true;
    this.errorMessage = '';
    this.successMessage = '';
    try {
      await this.branchesService.save(organizationId, this.form, this.editingBranchId ?? undefined);
      await Promise.all([this.load(), this.auth.refreshBranches()]);
      this.showForm = false;
      this.successMessage = this.editingBranchId ? 'Sucursal actualizada.' : 'Sucursal creada.';
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  async deactivate(branch: BranchRecord): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    if (!organizationId || !window.confirm(`¿Desactivar la sucursal “${branch.name}”?`)) return;

    this.errorMessage = '';
    this.successMessage = '';
    try {
      await this.branchesService.deactivate(organizationId, branch.id);
      await Promise.all([this.load(), this.auth.refreshBranches()]);
      this.successMessage = `Sucursal “${branch.name}” desactivada.`;
    } catch (error) {
      this.errorMessage = this.errorText(error);
    }
  }

  async clone(branch: BranchRecord): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    if (!organizationId || this.cloningBranchId) return;
    const name = window.prompt('Nombre de la nueva sucursal', `${branch.name} - copia`);
    if (name === null || !name.trim()) return;

    this.cloningBranchId = branch.id;
    this.errorMessage = '';
    this.successMessage = '';
    try {
      await this.branchesService.clone(organizationId, branch.id, name);
      await Promise.all([this.load(), this.auth.refreshBranches()]);
      this.successMessage = `Se creó “${name.trim()}” con la configuración y precios de “${branch.name}”. El inventario inicia vacío.`;
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.cloningBranchId = null;
    }
  }

  businessTypeName(key: string): string {
    return this.businessTypes.find((type) => type.key === key)?.name ?? key;
  }

  moduleName(key: string): string {
    const name = this.moduleOptions.find((item) => item.key === key)?.name;
    if (name) return name;
    return (
      {
        tienda: 'Tienda',
        taqueria: 'Taquería',
        panaderia: 'Panadería',
        pasteleria: 'Pastelería',
        ferreteria: 'Ferretería',
      }[key] ?? key
    );
  }

  async goHome(): Promise<void> {
    await this.router.navigateByUrl('/home');
  }

  private emptyForm(): BranchFormValue {
    const defaultType = this.businessTypes.find((type) => type.key === 'tienda') ?? this.businessTypes[0];
    return {
      name: '',
      businessType: defaultType?.key ?? 'tienda',
      modules: [...(defaultType?.default_modules ?? [])],
      timezone: 'America/Mexico_City',
      address: '',
      phone: '',
      taxRatePercent: 16,
      openingHours: '',
      receiptHeader: '',
      receiptFooter: '',
    };
  }

  private settingString(settings: Record<string, unknown>, key: string): string {
    const value = settings[key];
    return typeof value === 'string' ? value : '';
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : 'Ocurrió un error. Intenta nuevamente.';
  }
}
