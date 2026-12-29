import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Download, FileSpreadsheet, Printer } from 'lucide-react'
import { db } from '../db/database'
import { exportRowsToCSV, exportRowsToExcel } from '../services/backupService'
import { generatePeriodReport } from '../services/reportsService'
import { currentMonthRange, currentYearRange, formatDateAr, todayISO } from '../utils/dates'
import { formatMoney, formatQty } from '../utils/math'

type ReportKey =
  | 'pnl'
  | 'sales'
  | 'purchases'
  | 'expenses'
  | 'cash'
  | 'customer_debts'
  | 'supplier_debts'
  | 'products_profit'
  | 'stagnant'
  | 'expiring'
  | 'valuation'

const REPORT_OPTIONS: Array<{ key: ReportKey; label: string }> = [
  { key: 'pnl', label: 'الأرباح والخسائر وتكلفة البضاعة المباعة' },
  { key: 'sales', label: 'تقرير المبيعات التفصيلي' },
  { key: 'purchases', label: 'تقرير المشتريات' },
  { key: 'expenses', label: 'تقرير المصروفات حسب البند' },
  { key: 'cash', label: 'تقرير حركة الخزنة والتدفق النقدي' },
  { key: 'customer_debts', label: 'تقرير ديون العملاء' },
  { key: 'supplier_debts', label: 'تقرير مستحقات الموردين' },
  { key: 'products_profit', label: 'الأكثر مبيعاً والأرباح لكل صنف' },
  { key: 'stagnant', label: 'الأصناف الراكدة (لم تُبع خلال الفترة)' },
  { key: 'expiring', label: 'الأصناف القريبة من انتهاء الصلاحية' },
  { key: 'valuation', label: 'قيمة المخزون بالتكلفة الفعلية' },
]

export function ReportsPage() {
  const month = currentMonthRange()
  const [startDate, setStartDate] = useState(month.start)
  const [endDate, setEndDate] = useState(month.end)
  const [selected, setSelected] = useState<ReportKey>('pnl')

  const report = useLiveQuery(
    () => generatePeriodReport(startDate, endDate, db),
    [startDate, endDate]
  )

  const applyPreset = (preset: 'today' | 'month' | 'year') => {
    if (preset === 'today') {
      const t = todayISO()
      setStartDate(t)
      setEndDate(t)
    } else if (preset === 'month') {
      const m = currentMonthRange()
      setStartDate(m.start)
      setEndDate(m.end)
    } else {
      const y = currentYearRange()
      setStartDate(y.start)
      setEndDate(y.end)
    }
  }

  const getExportRows = (): Array<Record<string, unknown>> => {
    if (!report) return []
    switch (selected) {
      case 'pnl':
        return [
          { البند: 'إجمالي المبيعات', القيمة: report.grossSales },
          { البند: 'مرتجعات المبيعات', القيمة: report.salesReturnsTotal },
          { البند: 'صافي المبيعات', القيمة: report.netSales },
          { البند: 'تكلفة البضاعة المباعة (COGS)', القيمة: report.cogsTotal },
          { البند: 'مجمل الربح', القيمة: report.grossProfit },
          { البند: 'إيرادات أخرى', القيمة: report.otherIncome },
          { البند: 'إجمالي المصروفات', القيمة: report.expensesTotal },
          { البند: 'صافي الربح المحاسبي', القيمة: report.netProfit },
          { البند: 'صافي التدفق النقدي بالخزنة', القيمة: report.netCashFlow },
        ]
      case 'sales':
        return report.salesInvoices.map((s) => ({
          رقم_الفاتورة: s.invoiceNumber,
          التاريخ: s.date,
          العميل: s.customerName,
          الإجمالي: s.total,
          المدفوع: s.paidAmount,
          المتبقي: s.remainingAmount,
          التكلفة: s.cogsTotal,
          الربح: s.grossProfit,
        }))
      case 'purchases':
        return report.purchaseInvoices.map((p) => ({
          رقم_الفاتورة: p.invoiceNumber,
          التاريخ: p.date,
          المورد: p.supplierName,
          الإجمالي: p.total,
          المصروفات_الإضافية: p.extraExpenses,
          المدفوع: p.paidAmount,
          المتبقي: p.remainingAmount,
        }))
      case 'expenses':
        return report.expensesByCategory.map((e) => ({ البند: e.categoryName, العدد: e.count, الإجمالي: e.total }))
      case 'cash':
        return report.cashTransactions.map((c) => ({
          الرقم: c.transactionNumber,
          التاريخ: c.date,
          النوع: c.direction === 'in' ? 'وارد' : 'صادر',
          المبلغ: c.amount,
          البيان: c.description,
        }))
      case 'customer_debts':
        return report.customerDebts.map((c) => ({ العميل: c.name, الهاتف: c.phone, المديونية: c.balance }))
      case 'supplier_debts':
        return report.supplierDebts.map((s) => ({ المورد: s.name, الهاتف: s.phone, المستحق: s.balance }))
      case 'products_profit':
        return report.productPerformance.map((p) => ({
          الصنف: p.productName,
          الكمية_المباعة: p.soldQtyBase,
          المبيعات: p.revenue,
          التكلفة: p.cogs,
          الربح: p.profit,
          هامش_الربح: `${p.marginPercent}%`,
        }))
      case 'stagnant':
        return report.stagnantProducts.map((p) => ({
          الصنف: p.productName,
          الرصيد: p.stockQty,
          قيمة_المخزون: p.stockValue,
          آخر_بيع: p.lastSaleDate ?? 'لم يُبع',
        }))
      case 'expiring':
        return report.expiringBatches.map((b) => ({
          الصنف: b.productName,
          التشغيلة: b.batchNumber,
          الانتهاء: b.expiryDate,
          الأيام_المتبقية: b.daysLeft ?? '',
          الكمية: b.remainingQty,
          التكلفة: b.valueAtCost,
        }))
      case 'valuation':
        return report.inventoryValuation.map((v) => ({
          الكود: v.code,
          الصنف: v.productName,
          الرصيد: v.stockQty,
          متوسط_التكلفة: v.avgUnitCost,
          إجمالي_القيمة: v.totalValue,
        }))
    }
  }

  const fileName = `alam-al-ziraa-${selected}-${startDate}_${endDate}`

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="card no-print">
        <div className="seg-tabs mb-2">
          <button type="button" className="seg-tab" onClick={() => applyPreset('today')}>اليوم</button>
          <button type="button" className="seg-tab" onClick={() => applyPreset('month')}>هذا الشهر</button>
          <button type="button" className="seg-tab" onClick={() => applyPreset('year')}>هذا العام</button>
        </div>
        <div className="form-row">
          <div className="form-group" style={{ marginBottom: 8 }}>
            <label className="form-label">من تاريخ</label>
            <input type="date" className="form-input" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          <div className="form-group" style={{ marginBottom: 8 }}>
            <label className="form-label">إلى تاريخ</label>
            <input type="date" className="form-input" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </div>
        </div>
        <div className="form-group" style={{ marginBottom: 8 }}>
          <label className="form-label">نوع التقرير</label>
          <select className="form-select" value={selected} onChange={(e) => setSelected(e.target.value as ReportKey)}>
            {REPORT_OPTIONS.map((o) => (
              <option key={o.key} value={o.key}>{o.label}</option>
            ))}
          </select>
        </div>
        <div className="row-center" style={{ gap: 6 }}>
          <button type="button" className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => window.print()}>
            <Printer size={15} /> طباعة / PDF
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            style={{ flex: 1 }}
            onClick={() => exportRowsToExcel(getExportRows(), selected, fileName)}
          >
            <FileSpreadsheet size={15} /> Excel
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => exportRowsToCSV(getExportRows(), fileName)}
          >
            <Download size={15} /> CSV
          </button>
        </div>
      </div>

      {report && (
        <div className="card">
          <div style={{ marginBottom: 10, borderBottom: '1px solid var(--border)', paddingBottom: 8 }}>
            <h2 className="card-title">{REPORT_OPTIONS.find((o) => o.key === selected)?.label}</h2>
            <div className="text-xs muted">الفترة من {formatDateAr(startDate)} إلى {formatDateAr(endDate)}</div>
          </div>

          {selected === 'pnl' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="row-between text-sm"><span>إجمالي المبيعات ({report.salesCount} فاتورة)</span><strong className="num">{formatMoney(report.grossSales)}</strong></div>
              <div className="row-between text-sm"><span>مرتجعات المبيعات</span><strong className="num danger">-{formatMoney(report.salesReturnsTotal)}</strong></div>
              <div className="row-between text-sm"><span>صافي المبيعات</span><strong className="num">{formatMoney(report.netSales)}</strong></div>
              <div className="row-between text-sm"><span>الضريبة المحصلة (خارج الربح)</span><strong className="num muted">{formatMoney(report.salesTaxCollected)}</strong></div>
              <div className="row-between text-sm"><span>تكلفة البضاعة المباعة (COGS فعلية)</span><strong className="num danger">-{formatMoney(report.cogsTotal)}</strong></div>
              <div className="divider" />
              <div className="row-between text-sm fw-bold"><span>مجمل الربح</span><span className="num">{formatMoney(report.grossProfit)}</span></div>
              <div className="row-between text-sm"><span>إيرادات أخرى</span><strong className="num positive">+{formatMoney(report.otherIncome)}</strong></div>
              <div className="row-between text-sm"><span>إجمالي المصروفات</span><strong className="num danger">-{formatMoney(report.expensesTotal)}</strong></div>
              <div className="divider" />
              <div className="row-between fw-bold" style={{ fontSize: '1.08rem' }}>
                <span>صافي الربح المحاسبي</span>
                <span className={`num ${report.netProfit >= 0 ? 'positive' : 'danger'}`}>{formatMoney(report.netProfit)}</span>
              </div>
              <div className="text-xs muted">هامش صافي الربح: {report.profitMarginPercent}%</div>

              <div className="alert-box alert-info mt-1 text-xs" style={{ flexDirection: 'column', gap: 4 }}>
                <div className="fw-bold">مقارنة التدفق النقدي (مستقل عن الربح المحاسبي):</div>
                <div>الوارد النقدي للفترة: <strong className="num">{formatMoney(report.cashInTotal)}</strong> • الصادر: <strong className="num">{formatMoney(report.cashOutTotal)}</strong></div>
                <div>صافي التدفق النقدي: <strong className="num">{formatMoney(report.netCashFlow)}</strong> • رصيد الخزنة الحالي: <strong className="num">{formatMoney(report.currentCashBalance)}</strong></div>
                <div>حركات المخزون بالفترة: {report.movementSummary.count} حركة (+{formatQty(report.movementSummary.inQty)} / -{formatQty(report.movementSummary.outQty)})</div>
              </div>
            </div>
          )}

          {selected === 'sales' && (
            <div className="table-scroll">
              <table className="data-table">
                <thead><tr><th>الفاتورة</th><th>التاريخ</th><th>العميل</th><th>الإجمالي</th><th>الربح</th></tr></thead>
                <tbody>
                  {report.salesInvoices.map((s) => (
                    <tr key={s.id}>
                      <td>{s.invoiceNumber}</td><td>{formatDateAr(s.date)}</td><td>{s.customerName}</td>
                      <td className="num fw-bold">{formatMoney(s.total, false)}</td>
                      <td className="num positive">{formatMoney(s.grossProfit, false)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {selected === 'purchases' && (
            <>
              <div className="text-xs mb-2">صافي المشتريات: <strong className="num">{formatMoney(report.netPurchases)}</strong> ({report.purchaseCount} فاتورة)</div>
              <div className="table-scroll">
                <table className="data-table">
                  <thead><tr><th>الفاتورة</th><th>التاريخ</th><th>المورد</th><th>الإجمالي</th><th>المتبقي</th></tr></thead>
                  <tbody>
                    {report.purchaseInvoices.map((p) => (
                      <tr key={p.id}>
                        <td>{p.invoiceNumber}</td><td>{formatDateAr(p.date)}</td><td>{p.supplierName}</td>
                        <td className="num fw-bold">{formatMoney(p.total, false)}</td>
                        <td className="num">{formatMoney(p.remainingAmount, false)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {selected === 'expenses' && (
            <div className="list-stack">
              {report.expensesByCategory.map((e) => (
                <div key={e.categoryName} className="list-item">
                  <span>{e.categoryName} ({e.count})</span>
                  <strong className="num danger">{formatMoney(e.total)}</strong>
                </div>
              ))}
              {report.expensesByCategory.length === 0 && <div className="muted text-xs">لا توجد مصروفات خلال الفترة.</div>}
            </div>
          )}

          {selected === 'cash' && (
            <div className="table-scroll">
              <table className="data-table">
                <thead><tr><th>التاريخ</th><th>البيان</th><th>النوع</th><th>المبلغ</th></tr></thead>
                <tbody>
                  {report.cashTransactions.map((c) => (
                    <tr key={c.id}>
                      <td>{formatDateAr(c.date)}</td><td style={{ whiteSpace: 'normal' }}>{c.description}</td>
                      <td>{c.direction === 'in' ? 'وارد' : 'صادر'}</td>
                      <td className={`num fw-bold ${c.direction === 'in' ? 'positive' : 'danger'}`}>{formatMoney(c.amount, false)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {selected === 'customer_debts' && (
            <div className="list-stack">
              {report.customerDebts.map((c) => (
                <div key={c.id} className="list-item">
                  <div><div className="fw-bold text-sm">{c.name}</div><div className="text-xs muted num">{c.phone}</div></div>
                  <strong className="num danger">{formatMoney(c.balance)}</strong>
                </div>
              ))}
              {report.customerDebts.length === 0 && <div className="muted text-xs">لا توجد مديونيات عملاء حالياً.</div>}
            </div>
          )}

          {selected === 'supplier_debts' && (
            <div className="list-stack">
              {report.supplierDebts.map((s) => (
                <div key={s.id} className="list-item">
                  <div><div className="fw-bold text-sm">{s.name}</div><div className="text-xs muted num">{s.phone}</div></div>
                  <strong className="num danger">{formatMoney(s.balance)}</strong>
                </div>
              ))}
              {report.supplierDebts.length === 0 && <div className="muted text-xs">لا توجد مستحقات للموردين حالياً.</div>}
            </div>
          )}

          {selected === 'products_profit' && (
            <div className="table-scroll">
              <table className="data-table">
                <thead><tr><th>الصنف</th><th>الكمية</th><th>المبيعات</th><th>التكلفة</th><th>الربح</th></tr></thead>
                <tbody>
                  {report.productPerformance.map((p) => (
                    <tr key={p.productId}>
                      <td>{p.productName}</td>
                      <td className="num">{formatQty(p.soldQtyBase)} {p.baseUnit}</td>
                      <td className="num">{formatMoney(p.revenue, false)}</td>
                      <td className="num">{formatMoney(p.cogs, false)}</td>
                      <td className="num fw-bold positive">{formatMoney(p.profit, false)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {selected === 'stagnant' && (
            <div className="list-stack">
              {report.stagnantProducts.map((p) => (
                <div key={p.productId} className="list-item">
                  <div>
                    <div className="fw-bold text-sm">{p.productName}</div>
                    <div className="text-xs muted">الرصيد: {formatQty(p.stockQty)} {p.baseUnit} • آخر بيع: {p.lastSaleDate ? formatDateAr(p.lastSaleDate) : 'لم يُبع'}</div>
                  </div>
                  <strong className="num">{formatMoney(p.stockValue)}</strong>
                </div>
              ))}
              {report.stagnantProducts.length === 0 && <div className="muted text-xs">لا توجد أصناف راكدة.</div>}
            </div>
          )}

          {selected === 'expiring' && (
            <div className="list-stack">
              {report.expiringBatches.map((b) => (
                <div key={b.batchId} className="list-item">
                  <div>
                    <div className="fw-bold text-sm">{b.productName}</div>
                    <div className="text-xs muted">تشغيلة {b.batchNumber} • ينتهي {formatDateAr(b.expiryDate)}</div>
                  </div>
                  <span className={`badge ${(b.daysLeft ?? 0) <= 0 ? 'badge-red' : 'badge-amber'}`}>
                    {(b.daysLeft ?? 0) <= 0 ? 'منتهي' : `${b.daysLeft} يوم`}
                  </span>
                </div>
              ))}
              {report.expiringBatches.length === 0 && <div className="muted text-xs">لا توجد تشغيلات قريبة من انتهاء الصلاحية.</div>}
            </div>
          )}

          {selected === 'valuation' && (
            <>
              <div className="alert-box alert-success mb-2">
                إجمالي قيمة المخزون بسعر التكلفة الفعلي: <strong className="num">{formatMoney(report.inventoryTotalValue)}</strong>
              </div>
              <div className="table-scroll">
                <table className="data-table">
                  <thead><tr><th>الصنف</th><th>الرصيد</th><th>متوسط التكلفة</th><th>القيمة</th></tr></thead>
                  <tbody>
                    {report.inventoryValuation.map((v) => (
                      <tr key={v.productId}>
                        <td>{v.productName}</td>
                        <td className="num">{formatQty(v.stockQty)} {v.baseUnit}</td>
                        <td className="num">{formatMoney(v.avgUnitCost, false)}</td>
                        <td className="num fw-bold">{formatMoney(v.totalValue, false)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
