import { Component, OnInit, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { IonContent, IonInput, IonButton } from '@ionic/angular';
import { AuthService } from '../../core/auth/auth.service';

@Component({
  selector: 'app-login',
  imports: [IonContent, IonInput, IonButton],
  template: `
    <ion-content>
      <main class="login-layout">
        <section class="login-story" aria-label="Punto de venta multi-sucursal">
          <div class="story-glow"></div>
          <div class="brand-lockup">
            <span class="brand-mark">P</span><span>punto<span class="brand-light">uno</span></span>
          </div>
          <div class="story-copy">
            <p class="story-kicker">CONTROL CLARO. NEGOCIO EN MARCHA.</p>
            <h1>Todo tu negocio,<br /><em>en un solo lugar.</em></h1>
            <p class="story-description">
              Ventas, inventario y sucursales conectados para que cada decisión sea más sencilla.
            </p>
            <div class="story-points">
              <div>
                <span>01</span>
                <p><strong>Una operación ordenada</strong><small>Desde la venta hasta el cierre de caja.</small></p>
              </div>
              <div>
                <span>02</span>
                <p><strong>Todas tus sucursales</strong><small>El mismo control, donde estés.</small></p>
              </div>
              <div>
                <span>03</span>
                <p><strong>Decisiones con claridad</strong><small>Inventario, costos e ingresos a la vista.</small></p>
              </div>
            </div>
          </div>
          <div class="story-footer">PUNTOUNO <span>·</span> GESTIÓN PARA NEGOCIOS</div>
        </section>
        <section class="login-side">
          <div class="login-card">
            <div class="mobile-brand brand-lockup">
              <span class="brand-mark">P</span><span>punto<span class="brand-light">uno</span></span>
            </div>
            <p class="login-kicker">BIENVENIDO DE VUELTA</p>
            <h2>Inicia sesión</h2>
            <p class="login-intro">Ingresa a tu espacio de trabajo para continuar.</p>
            <label class="login-label" for="login-email">Correo electrónico</label>
            <ion-input
              id="login-email"
              class="login-input"
              label="Correo electrónico"
              labelPlacement="stacked"
              fill="outline"
              type="email"
              autocomplete="username"
              placeholder="nombre@negocio.com"
              [value]="email()"
              (ionInput)="email.set($any($event).detail.value ?? '')"
            ></ion-input>
            <label class="login-label password-label" for="login-password">Contraseña</label>
            <ion-input
              id="login-password"
              class="login-input"
              label="Contraseña"
              labelPlacement="stacked"
              fill="outline"
              type="password"
              autocomplete="current-password"
              placeholder="Escribe tu contraseña"
              [value]="password()"
              (ionInput)="password.set($any($event).detail.value ?? '')"
              (keyup.enter)="submit()"
            ></ion-input>
            @if (error()) {
              <p class="error" role="alert">{{ error() }}</p>
            }
            <ion-button
              class="login-submit"
              expand="block"
              [disabled]="loading() || !email() || !password()"
              (click)="submit()"
            >
              {{ loading() ? 'Conectando…' : 'Entrar a mi negocio' }}
            </ion-button>
            <p class="secure-note"><span aria-hidden="true">●</span> Tu sesión se protege de forma segura</p>
          </div>
          <footer class="login-legal">© 2026 PuntoUno <span>·</span> Punto de venta multi-sucursal</footer>
        </section>
      </main>
    </ion-content>
  `,
  styles: [
    `
      :host {
        display: block;
      }
      ion-content {
        --background: #f5f7f5;
      }
      .login-layout {
        min-height: 100%;
        display: grid;
        grid-template-columns: minmax(0, 1.08fr) minmax(420px, 0.92fr);
      }
      .login-story {
        position: relative;
        isolation: isolate;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        overflow: hidden;
        min-height: 100vh;
        padding: 42px clamp(36px, 7vw, 104px) 30px;
        color: #f3f7f2;
        background: linear-gradient(145deg, #173d2f 0%, #0f3025 58%, #0a241d 100%);
      }
      .login-story::before {
        content: '';
        position: absolute;
        z-index: -1;
        width: 520px;
        height: 520px;
        right: -190px;
        bottom: 2%;
        border: 1px solid #ffffff12;
        border-radius: 50%;
        box-shadow:
          0 0 0 56px #ffffff08,
          0 0 0 112px #ffffff05;
      }
      .story-glow {
        position: absolute;
        z-index: -1;
        width: 420px;
        height: 420px;
        top: 18%;
        right: -120px;
        background: #9cca8730;
        filter: blur(100px);
        border-radius: 50%;
      }
      .brand-lockup {
        display: flex;
        align-items: center;
        gap: 11px;
        color: #fff;
        font-size: 19px;
        font-weight: 750;
        letter-spacing: -0.04em;
      }
      .brand-light {
        color: #a9c6ae;
        font-weight: 450;
      }
      .brand-mark {
        display: grid;
        width: 36px;
        height: 36px;
        place-items: center;
        color: #173d2f;
        background: #c8e3bd;
        border-radius: 12px 12px 12px 4px;
        font-size: 19px;
        font-weight: 850;
      }
      .story-copy {
        max-width: 560px;
        padding: 42px 0 36px;
      }
      .story-kicker,
      .login-kicker {
        margin: 0 0 18px;
        color: #acd0ae;
        font-size: 10px;
        font-weight: 800;
        letter-spacing: 0.17em;
      }
      .story-copy h1 {
        margin: 0;
        font-size: clamp(40px, 5vw, 66px);
        line-height: 1.04;
        letter-spacing: -0.065em;
      }
      .story-copy h1 em {
        color: #bbd4b6;
        font-family: Georgia, serif;
        font-weight: 400;
      }
      .story-description {
        max-width: 420px;
        margin: 22px 0 32px;
        color: #c4d2c9;
        font-size: 15px;
        line-height: 1.75;
      }
      .story-points {
        display: grid;
        gap: 17px;
      }
      .story-points > div {
        display: flex;
        align-items: center;
        gap: 15px;
      }
      .story-points > div > span {
        color: #a8c7a9;
        font-size: 10px;
        font-weight: 800;
        letter-spacing: 0.12em;
      }
      .story-points p {
        display: grid;
        gap: 3px;
        margin: 0;
      }
      .story-points strong {
        color: #f2f6f1;
        font-size: 12px;
        font-weight: 650;
      }
      .story-points small {
        color: #aebfb3;
        font-size: 11px;
      }
      .story-footer,
      .login-legal {
        color: #9eafa3;
        font-size: 9px;
        font-weight: 700;
        letter-spacing: 0.15em;
      }
      .story-footer span,
      .login-legal span {
        padding: 0 6px;
        color: #86ad88;
      }
      .login-side {
        display: flex;
        flex-direction: column;
        justify-content: center;
        align-items: center;
        padding: 48px clamp(28px, 6vw, 90px) 28px;
      }
      .login-card {
        width: min(100%, 390px);
      }
      .mobile-brand {
        display: none;
        color: #173d2f;
      }
      .mobile-brand .brand-mark {
        background: #d6ebd0;
      }
      .login-kicker {
        margin: 0 0 9px;
        color: #66866f;
      }
      .login-card h2 {
        margin: 0;
        color: #1c3027;
        font-size: 34px;
        font-weight: 750;
        letter-spacing: -0.055em;
      }
      .login-intro {
        margin: 9px 0 30px;
        color: #748279;
        font-size: 13px;
        line-height: 1.6;
      }
      .login-label {
        display: block;
        margin: 0 0 7px;
        color: #344b3e;
        font-size: 11px;
        font-weight: 700;
      }
      .login-input {
        --background: #fff;
        --border-color: #dfe7e1;
        --border-radius: 10px;
        --padding-start: 13px;
        --padding-end: 13px;
        --highlight-color-focused: #176b4b;
        margin-bottom: 19px;
        font-size: 13px;
      }
      .login-input::part(label) {
        display: none;
      }
      .password-label {
        margin-top: 1px;
      }
      .login-submit {
        --background: #176b4b;
        --background-hover: #125c40;
        --border-radius: 10px;
        min-height: 47px;
        margin: 8px 0 0;
        font-size: 12px;
        font-weight: 700;
        letter-spacing: 0.01em;
      }
      .login-submit[disabled] {
        --background: #a7b8ac;
        opacity: 1;
      }
      .error {
        margin: 0 0 12px;
        padding: 11px 13px;
        color: #9a3e35;
        background: #fff0ed;
        border: 1px solid #f3d8d3;
        border-radius: 9px;
        font-size: 12px;
      }
      .secure-note {
        margin: 17px 0 0;
        color: #7f8d84;
        text-align: center;
        font-size: 10px;
      }
      .secure-note span {
        margin-right: 6px;
        color: #33805b;
        font-size: 8px;
      }
      .login-legal {
        margin-top: 40px;
        color: #85938b;
        text-align: center;
        letter-spacing: 0.04em;
        font-weight: 500;
      }
      @media (max-width: 820px) {
        .login-layout {
          grid-template-columns: 1fr;
        }
        .login-story {
          min-height: auto;
          padding: 24px 26px 20px;
        }
        .story-copy {
          padding: 36px 0 24px;
        }
        .story-copy h1 {
          font-size: 40px;
        }
        .story-description {
          margin: 14px 0 0;
          font-size: 13px;
        }
        .story-points,
        .story-footer {
          display: none;
        }
        .login-side {
          padding: 36px 24px 24px;
        }
        .login-card {
          width: min(100%, 420px);
        }
        .mobile-brand {
          display: flex;
          margin-bottom: 34px;
        }
        .login-legal {
          margin-top: 26px;
        }
      }
      @media (max-width: 420px) {
        .story-copy h1 {
          font-size: 34px;
        }
        .login-card h2 {
          font-size: 29px;
        }
        .login-side {
          padding-inline: 20px;
        }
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
      this.error.set(connection ? 'No se pudo conectar. Revisa tu internet.' : 'Correo o contraseña incorrectos.');
      return;
    }
    await this.router.navigateByUrl('/home', { replaceUrl: true });
  }
}
