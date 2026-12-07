import { Injectable, inject } from '@angular/core';

import { SUPABASE } from '../../core/auth/supabase.client';

export interface SalesReport {
  saleCount: number;
  totalCents: number;
  netSalesCents: number;
  taxCents: number;
  costOfGoodsSoldCents: number;
  grossProfitCents: number;
  costedNetSalesCents: number;
  costedLineCount: number;
  uncostedLineCount: number;
  inventoryValueCents: number;
  unvaluedInventoryProducts: number;
  payments: { method: string; amountCents: number }[];
  products: { id: string; name: string; sku: string; quantityMilli: number; totalCents: number }[];
  branches: { id: string; name: string; saleCount: number; totalCents: number; netSalesCents: number }[];
}

interface SaleLineRow {
  id: string;
  product_id: string;
  product_name: string;
  sku: string | null;
  quantity_milli: number | string;
  total_cents: number | string;
  tax_cents?: number | string | null;
  tax_included?: boolean | null;
  unit_cost_cents?: number | string | null;
}

interface QueryResult<T> {
  data: T[] | null;
  error: { code?: string; message?: string } | null;
}

@Injectable({ providedIn: 'root' })
export class ReportsService {
  private readonly sb = inject(SUPABASE);
  returnSchemaAvailable = true;

  async sales(org: string, branch: string | null, from: string, to: string): Promise<SalesReport> {
    const sales: {
      id: string;
      branch_id: string;
      total_cents: number | string;
      subtotal_cents: number | string;
      tax_cents: number | string;
    }[] = [];
    let offset = 0;
    let totalRows: number;
    do {
      let query = this.sb
        .from('sales')
        .select('id,branch_id,total_cents,subtotal_cents,tax_cents', { count: offset === 0 ? 'exact' : undefined })
        .eq('organization_id', org)
        .in('status', ['completed', 'partially_refunded'])
        .gte('created_at', from)
        .lt('created_at', to);
      if (branch) query = query.eq('branch_id', branch);
      const { data, error, count } = await query.order('created_at', { ascending: false }).range(offset, offset + 999);
      if (error) throw error;
      sales.push(...((data ?? []) as typeof sales));
      totalRows = count ?? sales.length;
      offset += 1000;
    } while (sales.length < totalRows);

    const report: SalesReport = {
      saleCount: sales.length,
      totalCents: sales.reduce((sum, sale) => sum + Number(sale.total_cents), 0),
      netSalesCents: sales.reduce((sum, sale) => sum + Number(sale.subtotal_cents), 0),
      taxCents: sales.reduce((sum, sale) => sum + Number(sale.tax_cents), 0),
      costOfGoodsSoldCents: 0,
      grossProfitCents: 0,
      costedNetSalesCents: 0,
      costedLineCount: 0,
      uncostedLineCount: 0,
      inventoryValueCents: 0,
      unvaluedInventoryProducts: 0,
      payments: [],
      products: [],
      branches: [],
    };

    const branchIds = [...new Set(sales.map((sale) => sale.branch_id))];
    const branchNames = new Map<string, string>();
    for (let index = 0; index < branchIds.length; index += 300) {
      const { data, error } = await this.sb
        .from('branches')
        .select('id,name')
        .eq('organization_id', org)
        .in('id', branchIds.slice(index, index + 300));
      if (error) throw error;
      for (const item of data ?? []) branchNames.set(item.id, item.name);
    }
    const branchTotals = new Map<string, { saleCount: number; totalCents: number; netSalesCents: number }>();
    for (const sale of sales) {
      const totals = branchTotals.get(sale.branch_id) ?? { saleCount: 0, totalCents: 0, netSalesCents: 0 };
      totals.saleCount++;
      totals.totalCents += Number(sale.total_cents);
      totals.netSalesCents += Number(sale.subtotal_cents);
      branchTotals.set(sale.branch_id, totals);
    }
    report.branches = [...branchTotals]
      .map(([id, totals]) => ({ id, name: branchNames.get(id) ?? 'Sucursal', ...totals }))
      .sort((a, b) => b.totalCents - a.totalCents);

    const paymentTotals = new Map<string, number>();
    const productTotals = new Map<string, { name: string; sku: string; quantityMilli: number; totalCents: number }>();
    const ids = sales.map((sale) => sale.id);
    for (let index = 0; index < ids.length; index += 300) {
      const batch = ids.slice(index, index + 300);
      const [paymentResult, itemRows] = await Promise.all([
        this.sb.from('sale_payments').select('method,amount_cents').in('sale_id', batch),
        this.saleItems(batch),
      ]);
      if (paymentResult.error) throw paymentResult.error;
      for (const payment of paymentResult.data ?? [])
        paymentTotals.set(payment.method, (paymentTotals.get(payment.method) ?? 0) + Number(payment.amount_cents));

      const returnedBySaleItem = new Map<string, { quantity: bigint; subtotal: bigint; amount: bigint; tax: bigint }>();
      try {
        const { data: returnHeaders, error: returnHeadersError } = await this.sb
          .from('sale_returns')
          .select('id,sale_id,total_cents')
          .eq('organization_id', org)
          .in('sale_id', batch);
        if (returnHeadersError) throw returnHeadersError;
        const headers = returnHeaders ?? [];
        const returnIds = headers.map((row) => row.id);
        if (returnIds.length) {
          const [returnItemResult, returnPaymentResult] = await Promise.all([
            this.sb
              .from('sale_return_items')
              .select('sale_item_id,sale_id,subtotal_cents,amount_cents,tax_cents,quantity_milli')
              .in('return_id', returnIds),
            this.sb.from('sale_return_payments').select('return_id,method,amount_cents').in('return_id', returnIds),
          ]);
          if (returnItemResult.error) throw returnItemResult.error;
          if (returnPaymentResult.error) throw returnPaymentResult.error;
          const returnTaxBySale = new Map<string, number>();
          for (const header of headers) returnTaxBySale.set(header.sale_id, 0);
          for (const line of returnItemResult.data ?? []) {
            const current = returnedBySaleItem.get(line.sale_item_id) ?? {
              quantity: 0n,
              subtotal: 0n,
              amount: 0n,
              tax: 0n,
            };
            current.quantity += BigInt(String(line.quantity_milli));
            current.subtotal += BigInt(String(line.subtotal_cents));
            current.amount += BigInt(String(line.amount_cents));
            current.tax += BigInt(String(line.tax_cents));
            returnedBySaleItem.set(line.sale_item_id, current);
            returnTaxBySale.set(line.sale_id, (returnTaxBySale.get(line.sale_id) ?? 0) + Number(line.tax_cents));
          }
          for (const header of headers) {
            const sale = sales.find((row) => row.id === header.sale_id);
            if (!sale) continue;
            const amount = Number(header.total_cents);
            const returnedTax = returnTaxBySale.get(header.sale_id) ?? 0;
            report.totalCents -= amount;
            report.netSalesCents -= amount - returnedTax;
            report.taxCents -= returnedTax;
            const branchTotal = report.branches.find((row) => row.id === sale.branch_id);
            if (branchTotal) {
              branchTotal.totalCents -= amount;
              branchTotal.netSalesCents -= amount - returnedTax;
            }
          }
          for (const payment of returnPaymentResult.data ?? []) {
            const method = payment.method;
            paymentTotals.set(method, (paymentTotals.get(method) ?? 0) - Number(payment.amount_cents));
          }
          this.returnSchemaAvailable = true;
        }
      } catch (returnError) {
        if (this.isMissingReturnSchema(returnError)) this.returnSchemaAvailable = false;
        else throw returnError;
      }
      for (const item of itemRows) {
        const quantity = BigInt(String(item.quantity_milli));
        const lineTotal = BigInt(String(item.total_cents));
        const tax = BigInt(String(item.tax_cents ?? 0));
        const returned = returnedBySaleItem.get(item.id) ?? { quantity: 0n, subtotal: 0n, amount: 0n, tax: 0n };
        const remainingQuantity = quantity - returned.quantity;
        const row = productTotals.get(item.product_id) ?? {
          name: item.product_name,
          sku: item.sku ?? '',
          quantityMilli: 0,
          totalCents: 0,
        };
        row.quantityMilli += Number(remainingQuantity);
        row.totalCents += Number(lineTotal - returned.subtotal);
        productTotals.set(item.product_id, row);
        if (remainingQuantity <= 0n) continue;
        if (item.unit_cost_cents === null || item.unit_cost_cents === undefined) {
          report.uncostedLineCount++;
        } else {
          const unitCost = BigInt(String(item.unit_cost_cents));
          const cost = this.roundMilli(remainingQuantity * unitCost);
          const netLine = lineTotal - (item.tax_included ? tax : 0n) - (returned.amount - returned.tax);
          report.costedLineCount++;
          report.costOfGoodsSoldCents += Number(cost);
          report.costedNetSalesCents += Number(netLine);
        }
      }
    }
    report.grossProfitCents = report.costedNetSalesCents - report.costOfGoodsSoldCents;
    report.payments = [...paymentTotals].map(([method, amountCents]) => ({ method, amountCents }));
    report.products = [...productTotals]
      .map(([id, totals]) => ({ id, ...totals }))
      .sort((a, b) => b.totalCents - a.totalCents);
    await this.inventoryValue(org, branch, report);
    return report;
  }

  private async saleItems(ids: string[]): Promise<SaleLineRow[]> {
    const query = async (columns: string): Promise<QueryResult<SaleLineRow>> =>
      (await this.sb.from('sale_items').select(columns).in('sale_id', ids)) as unknown as QueryResult<SaleLineRow>;
    let result = await query(
      'id,product_id,product_name,sku,quantity_milli,total_cents,tax_cents,tax_included,unit_cost_cents',
    );
    if (result.error && this.isMissingColumn(result.error)) {
      result = await query('id,product_id,product_name,sku,quantity_milli,total_cents,tax_cents');
      if (result.error && this.isMissingColumn(result.error)) {
        result = await query('id,product_id,product_name,sku,quantity_milli,total_cents');
      }
    }
    if (result.error) throw result.error;
    return result.data ?? [];
  }

  private async inventoryValue(org: string, branch: string | null, report: SalesReport): Promise<void> {
    let balancesQuery = this.sb
      .from('inventory_balances')
      .select('branch_id,product_id,on_hand_milli')
      .eq('organization_id', org);
    let costsQuery = this.sb.from('branch_prices').select('branch_id,product_id,cost_cents').eq('organization_id', org);
    if (branch) {
      balancesQuery = balancesQuery.eq('branch_id', branch);
      costsQuery = costsQuery.eq('branch_id', branch);
    }
    const [balances, costs] = await Promise.all([balancesQuery, costsQuery]);
    if (balances.error) throw balances.error;
    if (costs.error) throw costs.error;
    const costByProduct = new Map(
      (costs.data ?? []).map((row) => [`${row.branch_id}:${row.product_id}`, row.cost_cents]),
    );
    let total = 0n;
    for (const balance of balances.data ?? []) {
      const unitCost = costByProduct.get(`${balance.branch_id}:${balance.product_id}`);
      if (unitCost === null || unitCost === undefined) {
        report.unvaluedInventoryProducts++;
      } else {
        total += this.roundMilli(BigInt(String(balance.on_hand_milli)) * BigInt(String(unitCost)));
      }
    }
    report.inventoryValueCents = Number(total);
  }

  private roundMilli(value: bigint): bigint {
    return value >= 0n ? (value + 500n) / 1000n : (value - 500n) / 1000n;
  }

  private isMissingColumn(error: { code?: string; message?: string }): boolean {
    return (
      ['42703', 'PGRST204'].includes(error.code ?? '') &&
      /tax_cents|tax_included|unit_cost_cents/i.test(error.message ?? '')
    );
  }

  private isMissingReturnSchema(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const code = 'code' in error ? String(error.code) : '';
    const message = 'message' in error ? String(error.message) : '';
    return ['42P01', 'PGRST205'].includes(code) && /sale_return|schema cache|relation/i.test(message);
  }
}
