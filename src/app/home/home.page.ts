import { Component, signal } from '@angular/core';
import {
  IonHeader,
  IonToolbar,
  IonTitle,
  IonContent,
  IonButton,
} from '@ionic/angular';
import { Capacitor } from '@capacitor/core';
import { BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';

@Component({
  selector: 'app-home',
  templateUrl: 'home.page.html',
  styleUrls: ['home.page.scss'],
  imports: [IonHeader, IonToolbar, IonTitle, IonContent, IonButton],
})
export class HomePage {
  result = signal('');
  error = signal('');

  async scan() {
    this.error.set('');
    this.result.set('');

    if (!Capacitor.isNativePlatform()) {
      this.error.set('El escáner solo funciona en la app nativa');
      return;
    }

    try {
      const perm = await BarcodeScanner.requestPermissions();
      if (perm.camera !== 'granted' && perm.camera !== 'limited') {
        this.error.set('Permiso de cámara denegado');
        return;
      }

      const { available } =
        await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable();
      if (!available) {
        await BarcodeScanner.installGoogleBarcodeScannerModule();
        this.error.set('Instalando el módulo de escaneo, reintenta en unos segundos');
        return;
      }

      const { barcodes } = await BarcodeScanner.scan();
      this.result.set(barcodes[0]?.rawValue ?? '(sin lectura)');
    } catch (e: any) {
      this.error.set(e?.message ?? String(e));
    }
  }
}