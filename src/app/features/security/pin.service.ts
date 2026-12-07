import { Injectable, inject } from '@angular/core';

import { SUPABASE } from '../../core/auth/supabase.client';

const PBKDF2_ITERATIONS = 310_000;

@Injectable({ providedIn: 'root' })
export class PinService {
  private readonly sb = inject(SUPABASE);

  async setPersonalPin(organizationId: string, pin: string): Promise<void> {
    if (!/^\d{4,12}$/.test(pin)) throw new Error('El PIN debe tener entre 4 y 12 dígitos.');
    const saltBytes = crypto.getRandomValues(new Uint8Array(16));
    const salt = this.toBase64(saltBytes);
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, [
      'deriveBits',
    ]);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: PBKDF2_ITERATIONS },
      material,
      256,
    );
    const pinHash = this.toBase64(new Uint8Array(bits));
    const { data, error: authError } = await this.sb.auth.getUser();
    if (authError || !data.user) throw new Error('Tu sesión expiró. Inicia sesión nuevamente.');
    const { error } = await this.sb.rpc('set_user_pin', {
      p_user: data.user.id,
      p_org: organizationId,
      p_hash: pinHash,
      p_salt: salt,
      p_iterations: PBKDF2_ITERATIONS,
    });
    if (error) throw error;
  }

  private toBase64(bytes: Uint8Array): string {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }
}
