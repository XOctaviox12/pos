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

import type { CatalogOutboxItem, LocalCategory, LocalProduct } from './catalog.local-store';
import { CatalogService, type CatalogTax } from './catalog.service';

interface ProductForm {
  name: string;
  sku: string;
  barcode: string;
  description: string;
  categoryId: string;
  unit: string;
  quantityPrecision: number;
  price: number;
  cost: number | null;
  taxId: string;
}

interface ImportProductRow {
  rowNumber: number;
  name: string;
  sku: string;
  barcode: string;
  description: string;
  category: string;
  unit: string;
  quantityPrecision: number;
  priceCents: number;
  costCents: number | null;
}

@Component({
  selector: 'app-catalog',
  templateUrl: './catalog.page.html',
  styleUrl: './catalog.page.scss',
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
export class CatalogPage {
  readonly auth = inject(AuthService);
  private readonly catalog = inject(CatalogService);
  private readonly router = inject(Router);

  categories: LocalCategory[] = [];
  products: LocalProduct[] = [];
  pendingCount = 0;
  loading = true;
  saving = false;
  activeTab: 'products' | 'categories' | 'taxes' = 'products';
  showForm = false;
  editingCategory: LocalCategory | null = null;
  editingProduct: LocalProduct | null = null;
  taxes: CatalogTax[] = [];
  productTaxLinks: Record<string, { tax_id: string; updated_at: string }> = {};
  editingTax: CatalogTax | null = null;
  taxForm = { name: '', ratePercent: 16, includedInPrice: false };
  search = '';
  syncMessage = '';
  errorMessage = '';
  successMessage = '';
  importReport: { imported: number; total: number; issues: string[] } | null = null;
  categoryForm = { name: '', color: '#2f7d57' };
  productForm: ProductForm = this.emptyProductForm();

  constructor() {
    void this.load();
    window.addEventListener('online', this.onOnline);
  }

  private readonly onOnline = (): void => {
    void this.load();
  };

  async load(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    const branchId = this.auth.activeBranchId();
    if (!organizationId || !branchId) {
      this.loading = false;
      this.errorMessage = 'Selecciona una sucursal para consultar el catálogo.';
      return;
    }
    this.loading = true;
    this.errorMessage = '';
    try {
      const result = await this.catalog.load(organizationId, branchId);
      this.categories = result.categories;
      this.products = result.products;
      this.taxes = await this.catalog.listTaxes(organizationId);
      this.productTaxLinks = await this.catalog.productTaxLinks(organizationId);
      this.pendingCount = result.pending.length;
      this.syncMessage = result.syncError
        ? `No se pudo sincronizar. Los cambios permanecen en este dispositivo. ${result.syncError}`
        : this.pendingCount
          ? `${this.pendingCount} cambio(s) local(es) esperan conexión.`
          : 'Catálogo sincronizado.';
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.loading = false;
    }
  }

  visibleProducts(): LocalProduct[] {
    const query = this.search.trim().toLocaleLowerCase('es-MX');
    if (!query) return this.products;
    return this.products.filter((product) =>
      [product.name, product.sku, product.barcode, this.categoryName(product.category_id)]
        .join(' ')
        .toLocaleLowerCase('es-MX')
        .includes(query),
    );
  }

  startCategory(): void {
    this.editingCategory = null;
    this.categoryForm = { name: '', color: '#2f7d57' };
    this.startForm('categories');
  }

  editCategory(category: LocalCategory): void {
    this.editingCategory = category;
    this.categoryForm = { name: category.name, color: category.color };
    this.startForm('categories');
  }

  startProduct(): void {
    this.editingProduct = null;
    this.productForm = this.emptyProductForm();
    this.startForm('products');
  }

  editProduct(product: LocalProduct): void {
    this.editingProduct = product;
    this.productForm = {
      name: product.name,
      sku: product.sku,
      barcode: product.barcode,
      description: product.description,
      categoryId: product.category_id ?? '',
      unit: product.unit,
      quantityPrecision: product.quantity_precision,
      price: product.price_cents / 100,
      cost: product.cost_cents === null ? null : product.cost_cents / 100,
      taxId: this.productTaxLinks[product.id]?.tax_id ?? '',
    };
    this.startForm('products');
  }

  cancelForm(): void {
    this.showForm = false;
    this.errorMessage = '';
  }

  async saveCategory(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    if (!organizationId || !this.categoryForm.name.trim()) {
      this.errorMessage = 'Escribe el nombre de la categoría.';
      return;
    }
    this.saving = true;
    this.errorMessage = '';
    try {
      await this.catalog.saveCategory(
        organizationId,
        this.editingCategory,
        this.categoryForm.name,
        this.categoryForm.color,
        await this.pendingItems(),
      );
      this.showForm = false;
      this.successMessage = 'Categoría guardada en este dispositivo.';
      await this.load();
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  async saveProduct(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    const branchId = this.auth.activeBranchId();
    const form = this.productForm;
    if (!organizationId || !branchId) {
      this.errorMessage = 'Selecciona una sucursal antes de guardar.';
      return;
    }
    if (!form.name.trim() || !Number.isFinite(form.price) || form.price < 0) {
      this.errorMessage = 'Escribe un nombre y un precio válido.';
      return;
    }
    if (form.cost !== null && (!Number.isFinite(form.cost) || form.cost < 0)) {
      this.errorMessage = 'El costo debe ser un importe válido o quedar vacío.';
      return;
    }
    const previousTaxId = this.editingProduct ? (this.productTaxLinks[this.editingProduct.id]?.tax_id ?? '') : '';
    if (previousTaxId !== form.taxId && !navigator.onLine) {
      this.errorMessage = 'La asignación de impuestos necesita conexión; no se guardó el producto.';
      return;
    }

    this.saving = true;
    this.errorMessage = '';
    try {
      const productId = await this.catalog.saveProduct(
        organizationId,
        branchId,
        this.editingProduct,
        {
          category_id: form.categoryId || null,
          sku: form.sku.trim(),
          barcode: form.barcode.trim(),
          name: form.name.trim(),
          description: form.description.trim(),
          unit: form.unit,
          quantity_precision: Math.max(0, Math.min(3, Number(form.quantityPrecision) || 0)),
          active: true,
          price_cents: Math.round(form.price * 100),
          cost_cents: form.cost === null ? null : Math.round(form.cost * 100),
        },
        await this.pendingItems(),
      );
      if (previousTaxId !== form.taxId) {
        const snapshot = await this.catalog.load(organizationId, branchId);
        if (snapshot.syncError)
          throw new Error(
            `Se guardó el producto localmente, pero no se pudo sincronizar para asignar el impuesto. ${snapshot.syncError}`,
          );
        const syncedProduct = snapshot.products.find((product) => product.id === productId);
        if (
          !syncedProduct ||
          syncedProduct.name !== form.name.trim() ||
          syncedProduct.price_cents !== Math.round(form.price * 100)
        ) {
          throw new Error(
            'El producto cambió en el servidor. Revisa el catálogo y vuelve a intentar la asignación fiscal.',
          );
        }
        await this.catalog.assignProductTax(organizationId, productId, form.taxId || null);
      }
      this.showForm = false;
      this.successMessage = 'Producto guardado en este dispositivo.';
      await this.load();
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  async deactivateCategory(category: LocalCategory): Promise<void> {
    if (this.productCount(category.id) > 0) {
      this.errorMessage = 'Mueve o desactiva los productos de esta categoría antes de desactivarla.';
      return;
    }
    if (!window.confirm(`¿Desactivar la categoría “${category.name}”?`)) return;
    await this.runLocalChange(() => this.catalog.deactivateCategory(category));
  }

  async deactivateProduct(product: LocalProduct): Promise<void> {
    const branchId = this.auth.activeBranchId();
    if (!branchId || !window.confirm(`¿Desactivar “${product.name}”?`)) return;
    await this.runLocalChange(() => this.catalog.deactivateProduct(product, branchId));
  }

  async importCsv(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    const organizationId = this.auth.activeOrganizationId();
    const branchId = this.auth.activeBranchId();
    if (!organizationId || !branchId) return;
    this.saving = true;
    this.errorMessage = '';
    this.successMessage = '';
    this.importReport = null;
    try {
      if (file.size > 10 * 1024 * 1024)
        throw new Error('El CSV supera el límite de 10 MB. Divide el archivo e inténtalo otra vez.');
      const rows = this.parseCsv(await file.text());
      if (rows.length < 2) throw new Error('El CSV no contiene filas de productos.');
      if (rows.length > 25_001) throw new Error('El CSV supera el límite de 25,000 productos por importación.');
      const headerMap = this.mapCsvHeaders(rows[0]);
      if (headerMap['name'] === undefined || headerMap['price'] === undefined) {
        throw new Error('Faltan columnas obligatorias: nombre/name y precio/price.');
      }

      const issues: string[] = [];
      const prepared: ImportProductRow[] = [];
      const seenSkus = new Set<string>();
      const seenBarcodes = new Set<string>();
      const existingSkus = new Set(
        this.products.map((product) => product.sku.trim().toLocaleLowerCase('es-MX')).filter(Boolean),
      );
      const existingBarcodes = new Set(this.products.map((product) => product.barcode.trim()).filter(Boolean));
      const dataRows = rows.slice(1);
      for (let index = 0; index < dataRows.length; index++) {
        const cells = dataRows[index];
        const rowNumber = index + 2;
        const value = (key: string): string => {
          const columnIndex = headerMap[key];
          return columnIndex === undefined ? '' : (cells[columnIndex] ?? '').trim();
        };
        const rowIssues: string[] = [];
        if (cells.length !== rows[0].length) {
          issues.push(`Fila ${rowNumber}: contiene ${cells.length} columnas y el encabezado define ${rows[0].length}.`);
          continue;
        }
        const name = value('name');
        const rawPrice = value('price');
        const price = this.parseImportAmount(rawPrice);
        const parsedUnit = this.normalizeUnit(value('unit'));
        const unit = parsedUnit ?? 'piece';
        const sku = value('sku');
        const barcode = value('barcode');
        const rawPrecision = value('quantity_precision');
        const quantityPrecision = rawPrecision
          ? Number(rawPrecision)
          : ['kg', 'g', 'liter', 'ml', 'meter'].includes(unit)
            ? 3
            : 0;
        const cost = value('cost') ? this.parseImportAmount(value('cost')) : null;

        if (!name) rowIssues.push('falta el nombre');
        else if (name.length > 160) rowIssues.push('el nombre supera 160 caracteres');
        if (value('category').length > 80) rowIssues.push('la categoría supera 80 caracteres');
        if (price === null) rowIssues.push(`precio inválido (“${rawPrice}”)`);
        if (!parsedUnit) rowIssues.push(`unidad inválida (“${value('unit')}”)`);
        if (!Number.isInteger(quantityPrecision) || quantityPrecision < 0 || quantityPrecision > 3) {
          rowIssues.push('la precisión debe ser un entero de 0 a 3');
        }
        if (value('cost') && cost === null) rowIssues.push(`costo inválido (“${value('cost')}”)`);

        const normalizedSku = sku.toLocaleLowerCase('es-MX');
        if (normalizedSku && (seenSkus.has(normalizedSku) || existingSkus.has(normalizedSku))) {
          rowIssues.push(`SKU duplicado (“${sku}”)`);
        }
        if (barcode && (seenBarcodes.has(barcode) || existingBarcodes.has(barcode))) {
          rowIssues.push(`código de barras duplicado (“${barcode}”)`);
        }
        if (rowIssues.length) {
          issues.push(`Fila ${rowNumber}: ${rowIssues.join('; ')}.`);
          continue;
        }

        if (normalizedSku) seenSkus.add(normalizedSku);
        if (barcode) seenBarcodes.add(barcode);
        prepared.push({
          rowNumber,
          name,
          sku,
          barcode,
          description: value('description'),
          category: value('category'),
          unit,
          quantityPrecision,
          priceCents: Math.round(price! * 100),
          costCents: cost === null ? null : Math.round(cost * 100),
        });
      }

      let imported = 0;
      const pending = await this.pendingItems();
      const categoriesByName = new Map(
        this.categories.map((category) => [this.normalizeHeader(category.name), category]),
      );
      for (const item of prepared) {
        try {
          let categoryId: string | null = null;
          if (item.category) {
            const categoryKey = this.normalizeHeader(item.category);
            let category = categoriesByName.get(categoryKey);
            if (!category) {
              const categoryIdFromSave = await this.catalog.saveCategory(
                organizationId,
                null,
                item.category,
                '#2f7d57',
                pending,
              );
              category = {
                id: categoryIdFromSave,
                organization_id: organizationId,
                name: item.category,
                color: '#2f7d57',
                deleted_at: null,
                updated_at: new Date().toISOString(),
              };
              categoriesByName.set(categoryKey, category);
              this.categories = [...this.categories, category];
            }
            categoryId = category.id;
          }
          await this.catalog.saveProduct(
            organizationId,
            branchId,
            null,
            {
              category_id: categoryId,
              sku: item.sku,
              barcode: item.barcode,
              name: item.name,
              description: item.description,
              unit: item.unit,
              quantity_precision: item.quantityPrecision,
              active: true,
              price_cents: item.priceCents,
              cost_cents: item.costCents,
            },
            pending,
          );
          imported++;
        } catch (error) {
          issues.push(`Fila ${item.rowNumber}: ${this.errorText(error)}`);
        }
      }
      this.importReport = { imported, total: dataRows.length, issues };
      this.successMessage = imported
        ? `${imported} de ${dataRows.length} producto(s) guardado(s) localmente.`
        : 'No se importó ningún producto. Revisa el detalle por fila.';
      await this.load();
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  clearImportReport(): void {
    this.importReport = null;
  }

  categoryName(categoryId: string | null): string {
    return this.categories.find((category) => category.id === categoryId)?.name ?? 'Sin categoría';
  }

  productCount(categoryId: string): number {
    return this.products.filter((product) => product.category_id === categoryId).length;
  }

  money(cents: number): string {
    return new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(cents / 100);
  }

  async goHome(): Promise<void> {
    await this.router.navigateByUrl('/home');
  }

  private async runLocalChange(change: () => Promise<void>): Promise<void> {
    try {
      await change();
      this.successMessage = 'Cambio guardado en este dispositivo.';
      await this.load();
    } catch (error) {
      this.errorMessage = this.errorText(error);
    }
  }

  private async pendingItems(): Promise<CatalogOutboxItem[]> {
    const organizationId = this.auth.activeOrganizationId();
    if (!organizationId) return [];
    return this.catalog.pending(organizationId);
  }

  startTax(): void {
    this.editingTax = null;
    this.taxForm = { name: '', ratePercent: 16, includedInPrice: false };
    this.startForm('taxes');
  }

  editTax(tax: CatalogTax): void {
    this.editingTax = tax;
    this.taxForm = {
      name: tax.name,
      ratePercent: tax.rate_basis_points / 100,
      includedInPrice: tax.included_in_price,
    };
    this.startForm('taxes');
  }

  async saveTax(): Promise<void> {
    const organizationId = this.auth.activeOrganizationId();
    const { name, ratePercent, includedInPrice } = this.taxForm;
    if (!organizationId || !name.trim()) {
      this.errorMessage = 'Escribe el nombre del impuesto.';
      return;
    }
    if (!Number.isFinite(ratePercent) || ratePercent < 0 || ratePercent > 100) {
      this.errorMessage = 'La tasa debe estar entre 0% y 100%.';
      return;
    }
    this.saving = true;
    this.errorMessage = '';
    try {
      await this.catalog.saveTax(organizationId, this.editingTax, name, Math.round(ratePercent * 100), includedInPrice);
      this.showForm = false;
      this.successMessage = 'Impuesto guardado en el negocio.';
      await this.load();
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  async deactivateTax(tax: CatalogTax): Promise<void> {
    if (!window.confirm(`¿Desactivar el impuesto “${tax.name}”?`)) return;
    this.saving = true;
    this.errorMessage = '';
    try {
      await this.catalog.deactivateTax(tax);
      this.successMessage = 'Impuesto desactivado.';
      await this.load();
    } catch (error) {
      this.errorMessage = this.errorText(error);
    } finally {
      this.saving = false;
    }
  }

  private startForm(tab: 'products' | 'categories' | 'taxes'): void {
    this.activeTab = tab;
    this.showForm = true;
    this.errorMessage = '';
    this.successMessage = '';
  }

  private emptyProductForm(): ProductForm {
    return {
      name: '',
      sku: '',
      barcode: '',
      description: '',
      categoryId: '',
      unit: 'piece',
      quantityPrecision: 0,
      price: 0,
      cost: null,
      taxId: '',
    };
  }

  private parseCsv(text: string): string[][] {
    const cleanText = text.replace(/^\uFEFF/, '');
    const delimiter = this.detectCsvDelimiter(cleanText);
    const rows: string[][] = [];
    let row: string[] = [];
    let value = '';
    let quoted = false;
    for (let index = 0; index < cleanText.length; index++) {
      const char = cleanText[index];
      if (char === '"' && quoted && cleanText[index + 1] === '"') {
        value += '"';
        index++;
      } else if (char === '"' && !quoted && value.length === 0) {
        quoted = !quoted;
      } else if (char === '"' && quoted) {
        quoted = false;
      } else if (char === delimiter && !quoted) {
        row.push(value);
        value = '';
      } else if ((char === '\n' || char === '\r') && !quoted) {
        if (char === '\r' && text[index + 1] === '\n') index++;
        row.push(value);
        if (row.some((cell) => cell.trim())) rows.push(row);
        row = [];
        value = '';
      } else {
        value += char;
      }
    }
    if (quoted) throw new Error('El CSV termina con una celda entre comillas sin cerrar.');
    row.push(value);
    if (row.some((cell) => cell.trim())) rows.push(row);
    return rows;
  }

  private detectCsvDelimiter(text: string): string {
    const counts = new Map<string, number>([
      [',', 0],
      [';', 0],
      ['\t', 0],
    ]);
    let quoted = false;
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (char === '"' && text[index + 1] === '"' && quoted) {
        index++;
      } else if (char === '"') {
        quoted = !quoted;
      } else if (!quoted && (char === '\n' || char === '\r')) {
        break;
      } else if (!quoted && counts.has(char)) {
        counts.set(char, (counts.get(char) ?? 0) + 1);
      }
    }
    return [...counts].sort((left, right) => right[1] - left[1])[0][0];
  }

  private mapCsvHeaders(headers: string[]): Record<string, number> {
    const aliases: Record<string, string[]> = {
      name: ['name', 'nombre', 'producto', 'articulo'],
      price: ['price', 'precio', 'precio_venta', 'precioventa'],
      sku: ['sku', 'codigo', 'codigo_sku'],
      barcode: ['barcode', 'codigo_barras', 'codigodebarras', 'ean', 'upc'],
      category: ['category', 'categoria', 'rubro'],
      unit: ['unit', 'unidad', 'medida'],
      description: ['description', 'descripcion', 'detalle'],
      cost: ['cost', 'costo', 'costo_unitario'],
      quantity_precision: ['quantity_precision', 'precision', 'decimales'],
    };
    const normalized = headers.map((header) => this.normalizeHeader(header));
    return Object.fromEntries(
      Object.entries(aliases).flatMap(([key, names]) => {
        const index = normalized.findIndex((header) => names.includes(header));
        return index < 0 ? [] : [[key, index]];
      }),
    );
  }

  private normalizeHeader(value: string): string {
    return value
      .replace(/^\uFEFF/, '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLocaleLowerCase('es-MX')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  private normalizeUnit(value: string): string | null {
    const normalized = this.normalizeHeader(value).replace(/_/g, '');
    const units: Record<string, string> = {
      '': 'piece',
      piece: 'piece',
      pieces: 'piece',
      pieza: 'piece',
      piezas: 'piece',
      pza: 'piece',
      pzas: 'piece',
      kg: 'kg',
      kilo: 'kg',
      kilos: 'kg',
      kilogramo: 'kg',
      kilogramos: 'kg',
      g: 'g',
      gr: 'g',
      gramo: 'g',
      gramos: 'g',
      liter: 'liter',
      litro: 'liter',
      litros: 'liter',
      lt: 'liter',
      l: 'liter',
      ml: 'ml',
      mililitro: 'ml',
      mililitros: 'ml',
      meter: 'meter',
      metro: 'meter',
      metros: 'meter',
      m: 'meter',
      box: 'box',
      caja: 'box',
      cajas: 'box',
    };
    return units[normalized] ?? null;
  }

  private parseImportAmount(raw: string): number | null {
    let value = raw.trim().replace(/\s|\$|MXN|USD|EUR/gi, '');
    if (!value || !/^\+?[\d.,]+$/.test(value)) return null;
    value = value.replace(/^\+/, '');
    const comma = value.lastIndexOf(',');
    const dot = value.lastIndexOf('.');
    if (comma >= 0 && dot >= 0) {
      const decimalMark = comma > dot ? ',' : '.';
      const thousandsMark = decimalMark === ',' ? '.' : ',';
      value = value.split(thousandsMark).join('');
      if (decimalMark === ',') value = value.replace(',', '.');
    } else if (comma >= 0) {
      const parts = value.split(',');
      if (parts.length > 2) {
        if (!/^\d{1,3}(,\d{3})+$/.test(value)) return null;
        value = value.replace(/,/g, '');
      } else if (parts[1].length <= 2) {
        value = `${parts[0]}.${parts[1]}`;
      } else if (parts[1].length === 3 && parts[0].length <= 3) {
        value = `${parts[0]}${parts[1]}`;
      } else return null;
    } else if (dot >= 0) {
      const parts = value.split('.');
      if (parts.length > 2) {
        if (!/^\d{1,3}(\.\d{3})+$/.test(value)) return null;
        value = value.replace(/\./g, '');
      } else if (parts[1].length === 3 && parts[0].length <= 3) {
        value = `${parts[0]}${parts[1]}`;
      }
    }
    const amount = Number(value);
    return Number.isFinite(amount) && amount >= 0 && amount <= 90_000_000_000_000 ? amount : null;
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : 'Ocurrió un error. Intenta nuevamente.';
  }
}
