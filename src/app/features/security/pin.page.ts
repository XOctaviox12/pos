import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { IonButton, IonContent, IonHeader, IonInput, IonItem, IonTitle, IonToolbar } from '@ionic/angular';

import { AuthService } from '../../core/auth/auth.service';

import { PinService } from './pin.service';

@Component({
  selector: 'app-pin',
  templateUrl: './pin.page.html',
  styleUrl: './pin.page.scss',
  imports: [FormsModule, IonButton, IonContent, IonHeader, IonInput, IonItem, IonTitle, IonToolbar],
})
export class PinPage {
  readonly auth = inject(AuthService);
  private readonly service = inject(PinService);
  private readonly router = inject(Router);
  pin = '';
  confirmPin = '';
  saving = false;
  error = '';
  success = '';
  async save(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    if (!organizationId) {
      this.error = 'Selecciona un negocio antes de configurar el PIN.';
      return;
    }
    if (!/^\d{4,12}$/.test(this.pin)) {
      this.error = 'El PIN debe contener de 4 a 12 dígitos.';
      return;
    }
    if (this.pin !== this.confirmPin) {
      this.error = 'Los PIN no coinciden.';
      return;
    }
    this.saving = true;
    this.error = '';
    this.success = '';
    try {
      await this.service.setPersonalPin(organizationId, this.pin);
      this.pin = '';
      this.confirmPin = '';
      this.success = 'PIN personal actualizado.';
    } catch (e) {
      this.error = e instanceof Error ? e.message : 'No se pudo guardar el PIN.';
    } finally {
      this.saving = false;
    }
  }
  async back(): Promise<void> {
    await this.router.navigateByUrl('/home');
  }
}
