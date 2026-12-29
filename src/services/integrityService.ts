import { db, type AlamAlZiraaDB } from '../db/database'
import { addMoney, addQty, roundMoney, roundQty, subMoney } from '../utils/math'

export interface IntegrityReport {
  ok: boolean
  checkedAt: string
  stockDiscrepancies: Array<{ productId: string; productName: string; batchSum: number; movementSum: number }>
  cashBalance: number
  customerDebtTotal: number
  supplierPayableTotal: number
  invoiceCountMismatch: string[]
}

/**
 * Verifies core double-entry invariants across the entire database:
 * 1. For every product: SUM(batches.remainingQtyBase) === SUM(stockMovements.qtyChangeBase)
 * 2. All posted sales/purchases have matching item records
 * 3. Totals recomputed directly from immutable ledger tables
 */
export async function runIntegrityCheck(targetDb: AlamAlZiraaDB = db): Promise<IntegrityReport> {
  const [products, batches, movements, cashTxs, partyTxs, salesInvs, salesItems, purInvs, purItems] =
    await Promise.all([
      targetDb.products.toArray(),
      targetDb.batches.toArray(),
      targetDb.stockMovements.toArray(),
      targetDb.cashTransactions.toArray(),
      targetDb.partyTransactions.toArray(),
      targetDb.salesInvoices.toArray(),
      targetDb.salesInvoiceItems.toArray(),
      targetDb.purchaseInvoices.toArray(),
      targetDb.purchaseInvoiceItems.toArray(),
    ])

  const batchByProduct = new Map<string, number>()
  for (const b of batches) {
    batchByProduct.set(b.productId, addQty(batchByProduct.get(b.productId) ?? 0, b.remainingQtyBase))
  }

  const moveByProduct = new Map<string, number>()
  for (const m of movements) {
    moveByProduct.set(m.productId, addQty(moveByProduct.get(m.productId) ?? 0, m.qtyChangeBase))
  }

  const stockDiscrepancies: IntegrityReport['stockDiscrepancies'] = []
  for (const p of products) {
    const bSum = roundQty(batchByProduct.get(p.id) ?? 0)
    const mSum = roundQty(moveByProduct.get(p.id) ?? 0)
    if (Math.abs(bSum - mSum) > 0.0001) {
      stockDiscrepancies.push({ productId: p.id, productName: p.name, batchSum: bSum, movementSum: mSum })
    }
  }

  let cashBalance = 0
  for (const tx of cashTxs) {
    cashBalance = tx.direction === 'in' ? addMoney(cashBalance, tx.amount) : subMoney(cashBalance, tx.amount)
  }

  let customerDebtTotal = 0
  let supplierPayableTotal = 0
  for (const tx of partyTxs) {
    if (tx.partyType === 'customer') {
      customerDebtTotal = addMoney(customerDebtTotal, tx.balanceImpact)
    } else {
      supplierPayableTotal = addMoney(supplierPayableTotal, tx.balanceImpact)
    }
  }

  const invoiceCountMismatch: string[] = []
  for (const inv of salesInvs) {
    const count = salesItems.filter((i) => i.invoiceId === inv.id).length
    if (count === 0) invoiceCountMismatch.push(`فاتورة بيع ${inv.invoiceNumber} بدون أصناف`)
  }
  for (const inv of purInvs) {
    const count = purItems.filter((i) => i.invoiceId === inv.id).length
    if (count === 0) invoiceCountMismatch.push(`فاتورة شراء ${inv.invoiceNumber} بدون أصناف`)
  }

  return {
    ok: stockDiscrepancies.length === 0 && invoiceCountMismatch.length === 0,
    checkedAt: new Date().toISOString(),
    stockDiscrepancies,
    cashBalance: roundMoney(cashBalance),
    customerDebtTotal: roundMoney(customerDebtTotal),
    supplierPayableTotal: roundMoney(supplierPayableTotal),
    invoiceCountMismatch,
  }
}
