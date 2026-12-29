import { db, type AlamAlZiraaDB } from '../db/database'
import type { CashTransaction, SalesInvoice, PurchaseInvoice, Product } from '../types/models'
import { currentMonthRange, daysUntil, todayISO } from '../utils/dates'
import { addMoney, addQty, d, roundMoney, roundQty, subMoney } from '../utils/math'

export interface DashboardMetrics {
  todaySales: number
  monthSales: number
  todayPurchases: number
  netProfitMonth: number
  netProfitTotal: number
  totalExpensesMonth: number
  totalExpensesAll: number
  cashBalance: number
  customerDebtTotal: number
  supplierPayableTotal: number
  inventoryValueAtCost: number
  productCount: number
  lowStockProducts: Array<{ product: Product; stockQty: number }>
  expiringBatches: Array<{
    batchId: string
    productId: string
    productName: string
    batchNumber: string
    expiryDate: string
    daysLeft: number
    remainingQty: number
    baseUnit: string
  }>
  recentOperations: Array<{
    id: string
    kind: 'sale' | 'purchase' | 'expense' | 'cash' | 'return'
    ref: string
    title: string
    amount: number
    date: string
    status?: string
  }>
  salesTrend7Days: Array<{ date: string; label: string; sales: number; profit: number }>
}

function inRange(dateStr: string, start?: string, end?: string): boolean {
  const day = dateStr.slice(0, 10)
  if (start && day < start) return false
  if (end && day > end) return false
  return true
}

export async function getDashboardMetrics(targetDb: AlamAlZiraaDB = db): Promise<DashboardMetrics> {
  const today = todayISO()
  const month = currentMonthRange()
  const [settings, products, batches, salesInvoices, purchaseInvoices, expenses, cashTxs, partyTxs, returns] =
    await Promise.all([
      targetDb.settings.get('app'),
      targetDb.products.toArray(),
      targetDb.batches.toArray(),
      targetDb.salesInvoices.toArray(),
      targetDb.purchaseInvoices.toArray(),
      targetDb.expenses.toArray(),
      targetDb.cashTransactions.toArray(),
      targetDb.partyTransactions.toArray(),
      targetDb.returns.toArray(),
    ])

  const expiryAlertDays = settings?.expiryAlertDays ?? 60
  const activeProducts = products.filter((p) => p.isActive)
  const productMap = new Map(products.map((p) => [p.id, p]))

  // Stock map & cost valuation
  const stockByProduct = new Map<string, number>()
  let inventoryValueDec = d(0)
  const expiringBatches: DashboardMetrics['expiringBatches'] = []

  for (const b of batches) {
    if (b.remainingQtyBase > 0) {
      stockByProduct.set(b.productId, addQty(stockByProduct.get(b.productId) ?? 0, b.remainingQtyBase))
      inventoryValueDec = inventoryValueDec.plus(d(b.remainingQtyBase).times(d(b.unitCostBase)))

      const left = daysUntil(b.expiryDate)
      if (left !== null && left <= expiryAlertDays) {
        const prod = productMap.get(b.productId)
        expiringBatches.push({
          batchId: b.id,
          productId: b.productId,
          productName: prod?.name ?? 'صنف',
          batchNumber: b.batchNumber,
          expiryDate: b.expiryDate,
          daysLeft: left,
          remainingQty: b.remainingQtyBase,
          baseUnit: prod?.baseUnit ?? '',
        })
      }
    }
  }
  expiringBatches.sort((a, b) => a.daysLeft - b.daysLeft)

  const lowStockProducts = activeProducts
    .map((product) => ({ product, stockQty: roundQty(stockByProduct.get(product.id) ?? 0) }))
    .filter((item) => item.stockQty <= item.product.lowStockThreshold)
    .sort((a, b) => a.stockQty - b.stockQty)

  // Sales & profit (posted, minus returns)
  let todaySales = 0
  let monthSales = 0
  let monthGrossProfit = 0
  let totalGrossProfit = 0

  const postedSales = salesInvoices.filter((inv) => inv.status !== 'cancelled')
  for (const inv of postedSales) {
    const netSaleTotal = subMoney(inv.total, inv.returnedAmount)
    const netTaxExclSale = subMoney(subMoney(inv.total, inv.taxAmount), inv.returnedAmount)
    const netCogs = subMoney(inv.cogsTotal, inv.returnedCogs)
    const netGross = subMoney(netTaxExclSale, netCogs)

    if (inv.date === today) todaySales = addMoney(todaySales, netSaleTotal)
    if (inRange(inv.date, month.start, month.end)) {
      monthSales = addMoney(monthSales, netSaleTotal)
      monthGrossProfit = addMoney(monthGrossProfit, netGross)
    }
    totalGrossProfit = addMoney(totalGrossProfit, netGross)
  }

  let todayPurchases = 0
  for (const pur of purchaseInvoices.filter((p) => p.status !== 'cancelled')) {
    if (pur.date === today) todayPurchases = addMoney(todayPurchases, subMoney(pur.total, pur.returnedAmount))
  }

  // Expenses (posted only)
  let totalExpensesMonth = 0
  let totalExpensesAll = 0
  for (const exp of expenses.filter((e) => e.status === 'posted')) {
    totalExpensesAll = addMoney(totalExpensesAll, exp.amount)
    if (inRange(exp.date, month.start, month.end)) {
      totalExpensesMonth = addMoney(totalExpensesMonth, exp.amount)
    }
  }

  // Other income (non-reversal cash transactions of type 'other_income')
  let otherIncomeMonth = 0
  let otherIncomeAll = 0
  let cashBalance = 0
  for (const tx of cashTxs) {
    cashBalance = tx.direction === 'in' ? addMoney(cashBalance, tx.amount) : subMoney(cashBalance, tx.amount)
    if (tx.type === 'other_income' && !tx.isReversed) {
      otherIncomeAll = addMoney(otherIncomeAll, tx.amount)
      if (inRange(tx.date, month.start, month.end)) {
        otherIncomeMonth = addMoney(otherIncomeMonth, tx.amount)
      }
    }
  }

  const netProfitMonth = subMoney(addMoney(monthGrossProfit, otherIncomeMonth), totalExpensesMonth)
  const netProfitTotal = subMoney(addMoney(totalGrossProfit, otherIncomeAll), totalExpensesAll)

  // Customer & supplier balances strictly from sub-ledger
  let customerDebtTotal = 0
  let supplierPayableTotal = 0
  for (const tx of partyTxs) {
    if (tx.partyType === 'customer') customerDebtTotal = addMoney(customerDebtTotal, tx.balanceImpact)
    else supplierPayableTotal = addMoney(supplierPayableTotal, tx.balanceImpact)
  }

  // 7-day sales trend
  const salesTrend7Days: DashboardMetrics['salesTrend7Days'] = []
  for (let i = 6; i >= 0; i--) {
    const dt = new Date()
    dt.setDate(dt.getDate() - i)
    const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
    const daySalesInvs = postedSales.filter((s) => s.date === iso)
    const daySales = daySalesInvs.reduce((acc, s) => addMoney(acc, subMoney(s.total, s.returnedAmount)), 0)
    const dayProfit = daySalesInvs.reduce(
      (acc, s) =>
        addMoney(acc, subMoney(subMoney(subMoney(s.total, s.taxAmount), s.returnedAmount), subMoney(s.cogsTotal, s.returnedCogs))),
      0
    )
    salesTrend7Days.push({
      date: iso,
      label: `${dt.getDate()}/${dt.getMonth() + 1}`,
      sales: daySales,
      profit: dayProfit,
    })
  }

  // Recent operations feed
  const recentRaw: Array<DashboardMetrics['recentOperations'][number] & { sortKey: string }> = [
    ...salesInvoices.map((s) => ({
      id: s.id,
      kind: 'sale' as const,
      ref: s.invoiceNumber,
      title: `بيع: ${s.customerName}`,
      amount: s.total,
      date: s.date,
      status: s.status,
      sortKey: s.createdAt,
    })),
    ...purchaseInvoices.map((p) => ({
      id: p.id,
      kind: 'purchase' as const,
      ref: p.invoiceNumber,
      title: `شراء: ${p.supplierName}`,
      amount: p.total,
      date: p.date,
      status: p.status,
      sortKey: p.createdAt,
    })),
    ...expenses.map((e) => ({
      id: e.id,
      kind: 'expense' as const,
      ref: e.expenseNumber,
      title: `مصروف: ${e.categoryName}`,
      amount: e.amount,
      date: e.date,
      status: e.status,
      sortKey: e.createdAt,
    })),
    ...returns.map((r) => ({
      id: r.id,
      kind: 'return' as const,
      ref: r.returnNumber,
      title: r.kind === 'sale_return' ? `مرتجع بيع: ${r.partyName}` : `مرتجع شراء: ${r.partyName}`,
      amount: r.totalAmount,
      date: r.date,
      status: 'posted',
      sortKey: r.createdAt,
    })),
  ]
  recentRaw.sort((a, b) => b.sortKey.localeCompare(a.sortKey))

  return {
    todaySales: roundMoney(todaySales),
    monthSales: roundMoney(monthSales),
    todayPurchases: roundMoney(todayPurchases),
    netProfitMonth: roundMoney(netProfitMonth),
    netProfitTotal: roundMoney(netProfitTotal),
    totalExpensesMonth: roundMoney(totalExpensesMonth),
    totalExpensesAll: roundMoney(totalExpensesAll),
    cashBalance: roundMoney(cashBalance),
    customerDebtTotal: roundMoney(customerDebtTotal),
    supplierPayableTotal: roundMoney(supplierPayableTotal),
    inventoryValueAtCost: roundMoney(inventoryValueDec),
    productCount: activeProducts.length,
    lowStockProducts,
    expiringBatches,
    recentOperations: recentRaw.slice(0, 10).map(({ sortKey: _s, ...rest }) => rest),
    salesTrend7Days,
  }
}

export interface PeriodReport {
  startDate: string
  endDate: string
  // 1. Sales
  salesInvoices: SalesInvoice[]
  salesCount: number
  grossSales: number
  salesReturnsTotal: number
  netSales: number
  salesTaxCollected: number
  salesDiscounts: number
  // 2. Purchases
  purchaseInvoices: PurchaseInvoice[]
  purchaseCount: number
  grossPurchases: number
  purchaseReturnsTotal: number
  netPurchases: number
  // 3 & 4. COGS & Profit/Loss
  cogsTotal: number
  grossProfit: number
  otherIncome: number
  expensesTotal: number
  netProfit: number
  profitMarginPercent: number
  // 5. Expenses breakdown
  expensesByCategory: Array<{ categoryName: string; total: number; count: number }>
  // 6. Cash flow (separate from profit!)
  cashInTotal: number
  cashOutTotal: number
  netCashFlow: number
  currentCashBalance: number
  cashTransactions: CashTransaction[]
  // 7 & 8. Receivables & Payables
  customerDebts: Array<{ id: string; name: string; phone: string; balance: number }>
  supplierDebts: Array<{ id: string; name: string; phone: string; balance: number }>
  // 9. Stock movements count
  movementSummary: { inQty: number; outQty: number; count: number }
  // 10 & 13. Best selling & profit per product
  productPerformance: Array<{
    productId: string
    productName: string
    baseUnit: string
    soldQtyBase: number
    revenue: number
    cogs: number
    profit: number
    marginPercent: number
  }>
  // 11. Slow moving / stagnant products
  stagnantProducts: Array<{
    productId: string
    productName: string
    stockQty: number
    stockValue: number
    baseUnit: string
    lastSaleDate: string | null
  }>
  // 12. Expiring batches
  expiringBatches: Array<{
    batchId: string
    productName: string
    batchNumber: string
    expiryDate: string
    daysLeft: number | null
    remainingQty: number
    valueAtCost: number
  }>
  // 14. Inventory valuation at cost
  inventoryValuation: Array<{
    productId: string
    productName: string
    code: string
    baseUnit: string
    stockQty: number
    avgUnitCost: number
    totalValue: number
  }>
  inventoryTotalValue: number
}

export async function generatePeriodReport(
  startDate: string,
  endDate: string,
  targetDb: AlamAlZiraaDB = db
): Promise<PeriodReport> {
  const [
    settings,
    products,
    batches,
    movements,
    salesInvs,
    salesItems,
    purInvs,
    expenses,
    cashTxs,
    customers,
    suppliers,
    partyTxs,
  ] = await Promise.all([
    targetDb.settings.get('app'),
    targetDb.products.toArray(),
    targetDb.batches.toArray(),
    targetDb.stockMovements.toArray(),
    targetDb.salesInvoices.toArray(),
    targetDb.salesInvoiceItems.toArray(),
    targetDb.purchaseInvoices.toArray(),
    targetDb.expenses.toArray(),
    targetDb.cashTransactions.toArray(),
    targetDb.customers.toArray(),
    targetDb.suppliers.toArray(),
    targetDb.partyTransactions.toArray(),
  ])

  const expiryAlertDays = settings?.expiryAlertDays ?? 60
  const productMap = new Map(products.map((p) => [p.id, p]))

  const periodSales = salesInvs.filter((s) => s.status !== 'cancelled' && inRange(s.date, startDate, endDate))
  const periodSaleIds = new Set(periodSales.map((s) => s.id))
  const periodPurchases = purInvs.filter((p) => p.status !== 'cancelled' && inRange(p.date, startDate, endDate))
  const periodExpenses = expenses.filter((e) => e.status === 'posted' && inRange(e.date, startDate, endDate))
  const periodCash = cashTxs.filter((c) => inRange(c.date, startDate, endDate))
  const periodMovements = movements.filter((m) => inRange(m.date, startDate, endDate))

  let grossSales = 0
  let salesReturnsTotal = 0
  let salesTaxCollected = 0
  let salesDiscounts = 0
  let cogsTotal = 0
  for (const s of periodSales) {
    grossSales = addMoney(grossSales, s.total)
    salesReturnsTotal = addMoney(salesReturnsTotal, s.returnedAmount)
    salesTaxCollected = addMoney(salesTaxCollected, s.taxAmount)
    salesDiscounts = addMoney(salesDiscounts, addMoney(s.itemDiscountTotal, s.invoiceDiscount))
    cogsTotal = addMoney(cogsTotal, subMoney(s.cogsTotal, s.returnedCogs))
  }
  const netSales = subMoney(grossSales, salesReturnsTotal)
  const netSalesExTax = subMoney(netSales, salesTaxCollected)
  const grossProfit = subMoney(netSalesExTax, cogsTotal)

  let grossPurchases = 0
  let purchaseReturnsTotal = 0
  for (const p of periodPurchases) {
    grossPurchases = addMoney(grossPurchases, p.total)
    purchaseReturnsTotal = addMoney(purchaseReturnsTotal, p.returnedAmount)
  }
  const netPurchases = subMoney(grossPurchases, purchaseReturnsTotal)

  // Expenses grouped by category
  const expCatMap = new Map<string, { categoryName: string; total: number; count: number }>()
  let expensesTotal = 0
  for (const e of periodExpenses) {
    expensesTotal = addMoney(expensesTotal, e.amount)
    const entry = expCatMap.get(e.categoryName) ?? { categoryName: e.categoryName, total: 0, count: 0 }
    entry.total = addMoney(entry.total, e.amount)
    entry.count += 1
    expCatMap.set(e.categoryName, entry)
  }

  let otherIncome = 0
  let cashInTotal = 0
  let cashOutTotal = 0
  for (const c of periodCash) {
    if (c.direction === 'in') cashInTotal = addMoney(cashInTotal, c.amount)
    else cashOutTotal = addMoney(cashOutTotal, c.amount)
    if (c.type === 'other_income' && !c.isReversed) otherIncome = addMoney(otherIncome, c.amount)
  }
  const netCashFlow = subMoney(cashInTotal, cashOutTotal)

  let currentCashBalance = 0
  for (const c of cashTxs) {
    currentCashBalance = c.direction === 'in' ? addMoney(currentCashBalance, c.amount) : subMoney(currentCashBalance, c.amount)
  }

  const netProfit = subMoney(addMoney(grossProfit, otherIncome), expensesTotal)
  const profitMarginPercent = netSalesExTax > 0 ? roundMoney(d(netProfit).dividedBy(d(netSalesExTax)).times(100)) : 0

  // Party debts
  const custBal = new Map<string, number>()
  const suppBal = new Map<string, number>()
  for (const tx of partyTxs) {
    if (tx.partyType === 'customer') custBal.set(tx.partyId, addMoney(custBal.get(tx.partyId) ?? 0, tx.balanceImpact))
    else suppBal.set(tx.partyId, addMoney(suppBal.get(tx.partyId) ?? 0, tx.balanceImpact))
  }

  const customerDebts = customers
    .map((c) => ({ id: c.id, name: c.name, phone: c.phone, balance: roundMoney(custBal.get(c.id) ?? 0) }))
    .filter((c) => c.balance !== 0)
    .sort((a, b) => b.balance - a.balance)

  const supplierDebts = suppliers
    .map((s) => ({ id: s.id, name: s.name, phone: s.phone, balance: roundMoney(suppBal.get(s.id) ?? 0) }))
    .filter((s) => s.balance !== 0)
    .sort((a, b) => b.balance - a.balance)

  // Movement summary
  let inQty = 0
  let outQty = 0
  for (const m of periodMovements) {
    if (m.qtyChangeBase > 0) inQty = addQty(inQty, m.qtyChangeBase)
    else outQty = addQty(outQty, Math.abs(m.qtyChangeBase))
  }

  // Product performance (best sellers & profit per product)
  const perfMap = new Map<string, { soldQtyBase: number; revenue: number; cogs: number; profit: number }>()
  const lastSaleByProduct = new Map<string, string>()

  const saleDateMap = new Map(salesInvs.filter((s) => s.status !== 'cancelled').map((s) => [s.id, s.date]))
  for (const item of salesItems) {
    const sDate = saleDateMap.get(item.invoiceId)
    if (sDate) {
      const prevDate = lastSaleByProduct.get(item.productId)
      if (!prevDate || sDate > prevDate) lastSaleByProduct.set(item.productId, sDate)
    }

    if (!periodSaleIds.has(item.invoiceId)) continue
    const netQty = Math.max(0, item.qtyBase - item.returnedQtyBase)
    if (netQty <= 0) continue
    const ratio = item.qtyBase > 0 ? d(netQty).dividedBy(d(item.qtyBase)) : d(0)
    const rev = roundMoney(d(item.lineTotal).times(ratio))
    const cogs = roundMoney(d(item.lineCogs).times(ratio))
    const prof = roundMoney(d(item.lineProfit).times(ratio))

    const cur = perfMap.get(item.productId) ?? { soldQtyBase: 0, revenue: 0, cogs: 0, profit: 0 }
    cur.soldQtyBase = addQty(cur.soldQtyBase, netQty)
    cur.revenue = addMoney(cur.revenue, rev)
    cur.cogs = addMoney(cur.cogs, cogs)
    cur.profit = addMoney(cur.profit, prof)
    perfMap.set(item.productId, cur)
  }

  const productPerformance = Array.from(perfMap.entries())
    .map(([productId, stats]) => {
      const prod = productMap.get(productId)
      return {
        productId,
        productName: prod?.name ?? 'صنف',
        baseUnit: prod?.baseUnit ?? '',
        ...stats,
        marginPercent: stats.revenue > 0 ? roundMoney(d(stats.profit).dividedBy(d(stats.revenue)).times(100)) : 0,
      }
    })
    .sort((a, b) => b.revenue - a.revenue)

  // Inventory valuation & expiring batches
  const invMap = new Map<string, { qty: number; valueDec: ReturnType<typeof d> }>()
  const expiringBatches: PeriodReport['expiringBatches'] = []

  for (const b of batches) {
    if (b.remainingQtyBase <= 0) continue
    const cur = invMap.get(b.productId) ?? { qty: 0, valueDec: d(0) }
    cur.qty = addQty(cur.qty, b.remainingQtyBase)
    const val = d(b.remainingQtyBase).times(d(b.unitCostBase))
    cur.valueDec = cur.valueDec.plus(val)
    invMap.set(b.productId, cur)

    if (b.expiryDate) {
      const left = daysUntil(b.expiryDate)
      if (left !== null && left <= expiryAlertDays) {
        expiringBatches.push({
          batchId: b.id,
          productName: productMap.get(b.productId)?.name ?? 'صنف',
          batchNumber: b.batchNumber,
          expiryDate: b.expiryDate,
          daysLeft: left,
          remainingQty: b.remainingQtyBase,
          valueAtCost: roundMoney(val),
        })
      }
    }
  }
  expiringBatches.sort((a, b) => (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999))

  let inventoryTotalValue = 0
  const inventoryValuation = products
    .filter((p) => (invMap.get(p.id)?.qty ?? 0) > 0)
    .map((p) => {
      const entry = invMap.get(p.id)!
      const totalVal = roundMoney(entry.valueDec)
      inventoryTotalValue = addMoney(inventoryTotalValue, totalVal)
      return {
        productId: p.id,
        productName: p.name,
        code: p.code,
        baseUnit: p.baseUnit,
        stockQty: entry.qty,
        avgUnitCost: entry.qty > 0 ? roundMoney(entry.valueDec.dividedBy(d(entry.qty))) : 0,
        totalValue: totalVal,
      }
    })
    .sort((a, b) => b.totalValue - a.totalValue)

  // Stagnant products: have stock > 0 and zero sales in selected period
  const stagnantProducts = inventoryValuation
    .filter((item) => !perfMap.has(item.productId))
    .map((item) => ({
      productId: item.productId,
      productName: item.productName,
      stockQty: item.stockQty,
      stockValue: item.totalValue,
      baseUnit: item.baseUnit,
      lastSaleDate: lastSaleByProduct.get(item.productId) ?? null,
    }))
    .sort((a, b) => b.stockValue - a.stockValue)

  return {
    startDate,
    endDate,
    salesInvoices: periodSales.sort((a, b) => b.date.localeCompare(a.date)),
    salesCount: periodSales.length,
    grossSales,
    salesReturnsTotal,
    netSales,
    salesTaxCollected,
    salesDiscounts,
    purchaseInvoices: periodPurchases.sort((a, b) => b.date.localeCompare(a.date)),
    purchaseCount: periodPurchases.length,
    grossPurchases,
    purchaseReturnsTotal,
    netPurchases,
    cogsTotal,
    grossProfit,
    otherIncome,
    expensesTotal,
    netProfit,
    profitMarginPercent,
    expensesByCategory: Array.from(expCatMap.values()).sort((a, b) => b.total - a.total),
    cashInTotal,
    cashOutTotal,
    netCashFlow,
    currentCashBalance,
    cashTransactions: periodCash.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)),
    customerDebts,
    supplierDebts,
    movementSummary: { inQty, outQty, count: periodMovements.length },
    productPerformance,
    stagnantProducts,
    expiringBatches,
    inventoryValuation,
    inventoryTotalValue,
  }
}
