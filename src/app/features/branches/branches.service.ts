import { Injectable, inject } from '@angular/core';

import { SUPABASE } from '../../core/auth/supabase.client';

export interface BusinessType {
  key: string;
  name: string;
  default_modules: string[];
}

export interface BranchFormValue {
  name: string;
  businessType: string;
  modules: string[];
  timezone: string;
  address: string;
  phone: string;
  taxRatePercent: number;
  openingHours: string;
  receiptHeader: string;
  receiptFooter: string;
}

export interface BranchModuleOption {
  key: string;
  name: string;
  description: string;
}

export const BRANCH_MODULE_OPTIONS: BranchModuleOption[] = [
  { key: 'catalog', name: 'Catálogo', description: 'Productos, categorías y precios.' },
  { key: 'sales', name: 'Punto de venta', description: 'Ventas, cobros y pagos.' },
  { key: 'cash', name: 'Caja', description: 'Turnos, movimientos y cortes.' },
  { key: 'inventory', name: 'Inventario', description: 'Existencias, ajustes y traspasos.' },
  { key: 'purchases', name: 'Compras', description: 'Proveedores, órdenes y recepciones.' },
  { key: 'orders', name: 'Comandas y pedidos', description: 'Mesas, pedidos para llevar y entregas.' },
  { key: 'kitchen', name: 'Cocina', description: 'Cola de preparación y estados.' },
  { key: 'reports', name: 'Reportes', description: 'Ingresos, costos y rendimiento.' },
  { key: 'sales-history', name: 'Historial de ventas', description: 'Recibos, cancelaciones y devoluciones.' },
  { key: 'staff', name: 'Equipo', description: 'Personal, sucursales y accesos.' },
  { key: 'audit', name: 'Bitácora', description: 'Cambios realizados en el negocio.' },
];

export interface BranchRecord {
  id: string;
  organization_id: string;
  name: string;
  business_type: string;
  modules: string[];
  timezone: string;
  settings: Record<string, unknown>;
}

@Injectable({ providedIn: 'root' })
export class BranchesService {
  private readonly sb = inject(SUPABASE);

  async listBusinessTypes(): Promise<BusinessType[]> {
    const { data, error } = await this.sb.from('business_types').select('key, name, default_modules').order('name');
    if (error) throw error;
    return (data ?? []) as BusinessType[];
  }

  async listBranches(organizationId: string): Promise<BranchRecord[]> {
    const { data, error } = await this.sb
      .from('branches')
      .select('id, organization_id, name, business_type, modules, timezone, settings')
      .eq('organization_id', organizationId)
      .is('deleted_at', null)
      .order('name');
    if (error) throw error;
    return (data ?? []) as BranchRecord[];
  }

  async save(organizationId: string, value: BranchFormValue, branchId?: string): Promise<void> {
    const type = (await this.listBusinessTypes()).find((item) => item.key === value.businessType);
    if (!type) throw new Error('Selecciona un giro válido.');

    const settings = {
      address: value.address.trim(),
      phone: value.phone.trim(),
      currency: 'MXN',
      tax_rate_basis_points: Math.round(Number(value.taxRatePercent) * 100),
      opening_hours: value.openingHours.trim(),
      receipt_header: value.receiptHeader.trim(),
      receipt_footer: value.receiptFooter.trim(),
    };
    const { error } = await this.sb.rpc('save_branch_configuration', {
      p_id: branchId ?? null,
      p_organization_id: organizationId,
      p_name: value.name.trim(),
      p_business_type: type.key,
      p_timezone: value.timezone,
      p_settings: settings,
      p_modules: value.modules,
    });
    if (error) {
      if (/save_branch_configuration|PGRST202|schema cache/i.test(error.message)) {
        throw new Error('Aplica la migración 20261230 para guardar los módulos de cada sucursal.');
      }
      throw error;
    }
  }

  async deactivate(organizationId: string, branchId: string): Promise<void> {
    const { error } = await this.sb.rpc('deactivate_branch', {
      p_organization_id: organizationId,
      p_branch_id: branchId,
    });
    if (error) throw error;
  }

  async clone(organizationId: string, branchId: string, name: string): Promise<void> {
    const { error } = await this.sb.rpc('clone_branch_configuration', {
      p_organization_id: organizationId,
      p_source_branch_id: branchId,
      p_new_name: name.trim(),
    });
    if (error) {
      if (/clone_branch_configuration|PGRST202|schema cache/i.test(error.message)) {
        throw new Error('Aplica la migración 20261230 para clonar sucursales y precios.');
      }
      throw error;
    }
  }
}
