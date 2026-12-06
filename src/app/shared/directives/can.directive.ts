import {
  Directive,
  TemplateRef,
  ViewContainerRef,
  effect,
  inject,
  input,
} from '@angular/core';
import { AuthService } from '../../core/auth/auth.service';

/** Uso: <ion-button *appCan="'branches.manage'">Nueva sucursal</ion-button> */
@Directive({ selector: '[appCan]' })
export class CanDirective {
  private readonly tpl = inject(TemplateRef<unknown>);
  private readonly vcr = inject(ViewContainerRef);
  private readonly auth = inject(AuthService);

  readonly appCan = input.required<string>();
  private shown = false;

  constructor() {
    effect(() => {
      const allowed = this.auth.can(this.appCan());
      if (allowed && !this.shown) {
        this.vcr.createEmbeddedView(this.tpl);
        this.shown = true;
      } else if (!allowed && this.shown) {
        this.vcr.clear();
        this.shown = false;
      }
    });
  }
}