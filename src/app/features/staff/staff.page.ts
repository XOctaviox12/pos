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
  IonTitle,
  IonToolbar,
} from '@ionic/angular';

import { AuthService } from '../../core/auth/auth.service';
import type { Role } from '../../core/auth/auth.service';

import { StaffService } from './staff.service';
import type { StaffMember } from './staff.service';

@Component({
  selector: 'app-staff',
  templateUrl: './staff.page.html',
  styleUrl: './staff.page.scss',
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
    IonTitle,
    IonToolbar,
  ],
})
export class StaffPage {
  readonly auth = inject(AuthService);
  private readonly staffService = inject(StaffService);
  private readonly router = inject(Router);

  readonly roles: { value: Role; label: string }[] = [
    { value: 'admin', label: 'Administrador' },
    { value: 'manager', label: 'Encargado' },
    { value: 'cashier', label: 'Cajero' },
    { value: 'waiter', label: 'Mesero' },
    { value: 'kitchen', label: 'Cocina' },
    { value: 'owner', label: 'Dueño' },
  ];

  members: StaffMember[] = [];
  loading = true;
  saving = false;
  showForm = false;
  editingMembershipId: string | null = null;
  email = '';
  branchId = '';
  role: Role = 'cashier';
  errorMessage = '';
  successMessage = '';

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    this.loading = true;
    this.errorMessage = '';
    try {
      this.members = organizationId ? await this.staffService.list(organizationId) : [];
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.loading = false;
    }
  }

  startCreate(): void {
    this.editingMembershipId = null;
    this.email = '';
    this.branchId = this.auth.activeBranchId() ?? '';
    this.role = 'cashier';
    this.errorMessage = '';
    this.successMessage = '';
    this.showForm = true;
  }

  startEdit(member: StaffMember): void {
    this.editingMembershipId = member.membership_id;
    this.email = member.email ?? '';
    this.branchId = member.branch_id ?? '';
    this.role = member.role;
    this.errorMessage = '';
    this.successMessage = '';
    this.showForm = true;
  }

  cancelForm(): void {
    this.showForm = false;
    this.errorMessage = '';
  }

  async submit(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    if (!organizationId) {
      this.errorMessage = 'No hay un negocio seleccionado.';
      return;
    }
    if (!this.email.trim()) {
      this.errorMessage = 'Escribe el correo de la cuenta que vas a asignar.';
      return;
    }

    this.saving = true;
    this.errorMessage = '';
    this.successMessage = '';
    try {
      await this.staffService.save(
        organizationId,
        this.email,
        this.branchId || null,
        this.role,
        this.editingMembershipId,
      );
      await Promise.all([this.load(), this.auth.refreshProfile()]);
      this.showForm = false;
      this.successMessage = this.editingMembershipId ? 'Asignación actualizada.' : 'Usuario agregado al equipo.';
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  async remove(member: StaffMember): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    const email = member.email ?? 'esta cuenta';
    if (!organizationId || !window.confirm(`¿Retirar la asignación de ${email}?`)) return;

    this.errorMessage = '';
    this.successMessage = '';
    try {
      await this.staffService.remove(organizationId, member.membership_id);
      await Promise.all([this.load(), this.auth.refreshProfile()]);
      this.successMessage = `Se retiró la asignación de ${email}.`;
    } catch (error) {
      this.errorMessage = this.errorText(error);
    }
  }

  roleName(role: Role): string {
    return this.roles.find((item) => item.value === role)?.label ?? role;
  }

  availableRoles(): { value: Role; label: string }[] {
    const organizationId = this.auth.activeOrganizationId();
    const canAssignOwner = this.auth
      .memberships()
      .some(
        (membership) =>
          membership.organization_id === organizationId && membership.role === 'owner' && membership.branch_id === null,
      );
    return this.roles.filter((item) => item.value !== 'owner' || canAssignOwner);
  }

  branchName(branchId: string | null): string {
    if (!branchId) return 'Todas las sucursales';
    return this.auth.branches().find((branch) => branch.id === branchId)?.name ?? 'Sucursal desactivada';
  }

  async goHome(): Promise<void> {
    await this.router.navigateByUrl('/home');
  }

  async manageBranches(): Promise<void> {
    await this.router.navigateByUrl('/branches');
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : 'Ocurrió un error. Intenta nuevamente.';
  }
}
