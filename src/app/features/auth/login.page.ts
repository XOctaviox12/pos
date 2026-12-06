import { Component, OnInit, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { IonContent, IonInput, IonButton } from '@ionic/angular';
import { AuthService } from '../../core/auth/auth.service';

@Component({
  selector: 'app-login',
  imports: [IonContent, IonInput, IonButton],
  template: `
    <ion-content class="ion-padding">
      <div class="card">
        <h1>Iniciar sesión</h1>

        <ion-input
          label="Correo"
          labelPlacement="floating"
          fill="outline"
          type="email"
          autocomplete="username"
          [value]="email()"
          (ionInput)="email.set($any($event).detail.value ?? '')"
        ></ion-input>

        <ion-input
          class="field"
          label="Contraseña"
          labelPlacement="floating"
          fill="outline"
          type="password"
          autocomplete="current-password"
          [value]="password()"
          (ionInput)="password.set($any($event).detail.value ?? '')"
          (keyup.enter)="submit()"
        ></ion-input>

        @if (error()) {
          <p class="error">{{ error() }}</p>
        }

        <ion-button
          class="field"
          expand="block"
          [disabled]="loading() || !email() || !password()"
          (click)="submit()"
        >
          {{ loading() ? 'Entrando...' : 'Entrar' }}
        </ion-button>
      </div>
    </ion-content>
  `,
  styles: [
    `
      .card {
        max-width: 360px;
        margin: 12vh auto 0;
      }
      .field {
        margin-top: 16px;
      }
      .error {
        color: var(--ion-color-danger);
        margin: 12px 0 0;
      }
    `,
  ],
})
export class LoginPage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  readonly email = signal('');
  readonly password = signal('');
  readonly loading = signal(false);
  readonly error = signal('');

  async ngOnInit(): Promise<void> {
    await this.auth.init();
    if (this.auth.isAuthenticated()) {
      await this.router.navigateByUrl('/home', { replaceUrl: true });
    }
  }

  async submit(): Promise<void> {
    if (this.loading() || !this.email() || !this.password()) return;

    this.error.set('');
    this.loading.set(true);
    const err = await this.auth.signIn(this.email().trim(), this.password());
    this.loading.set(false);

    if (err) {
      const connection = /fetch|network/i.test(err);
      this.error.set(
        connection
          ? 'No se pudo conectar. Revisa tu internet.'
          : 'Correo o contraseña incorrectos.',
      );
      return;
    }
    await this.router.navigateByUrl('/home', { replaceUrl: true });
  }
}