import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Ban, Plus, RotateCcw, ShoppingBag, Trash2 } from 'lucide-react'
import { EmptyState, Modal, useToast } from '../components/UI'
import { db } from '../db/database'
import { cancelPurchaseInvoice, postPurchaseInvoice, recordPurchaseReturn } from '../services/purchasesService'
import {
  PAID_CHANNEL_LABELS,
  type PaidChannel,
  type PurchaseInvoice,
  type PurchaseInvoiceItem,
} from '../types/models'
import { formatDateAr, todayISO } from '../utils/dates'
import { addMoney, d, formatMoney, formatQty, generateId, roundMoney, subMoney } from '../utils/math'
import { CancelReasonModal } from './SalesPage'

interface PurchaseLine {
  uid: string
  productId: string
  productName: string
  unitName: string
  unitFactor: number
  qty: number
  unitCost: number
  batchNumber: string
  productionDate: string
  expiryDate: string
}

export function PurchasesPage({ initialTab = 'history' }: { initialTab?: string }) {
  const { showToast } = useToast()
  const [tab, setTab] = useState<'new' | 'history'>(initialTab === 'new' ? 'new' : 'history')

  const products = useLiveQuery(() => db.products.toArray(), []) ?? []
  const productUnits = useLiveQuery(() => db.productUnits.toArray(), []) ?? []
  const suppliers = useLiveQuery(() => db.suppliers.toArray(), []) ?? []
  const invoices = useLiveQuery(() => db.purchaseInvoices.orderBy('createdAt').reverse().toArray(), []) ?? []

  const [supplierId, setSupplierId] = useState('')
  const [supplierInvoiceNumber, setSupplierInvoiceNumber] = useState('')
  const [date, setDate] = useState(todayISO())
  const [lines, setLines] = useState<PurchaseLine[]>([])
  const [selectedProdId, setSelectedProdId] = useState('')
  const [discount, setDiscount] = useState('0')
  const [extraExpenses, setExtraExpenses] = useState('0')
  const [payMode, setPayMode] = useState<'paid' | 'credit' | 'partial'>('paid')
  const [paidChannel, setPaidChannel] = useState<PaidChannel>('cash')
  const [partialPaid, setPartialPaid] = useState('')
  const [notes, setNotes] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState(() => generateId())
  const [saving, setSaving] = useState(false)

  const [viewing, setViewing] = useState<PurchaseInvoice | null>(null)
  const [cancelTarget, setCancelTarget] = useState<PurchaseInvoice | null>(null)
  const [returnTarget, setReturnTarget] = useState<PurchaseInvoice | null>(null)

  const addLine = () => {
    const prod = products.find((p) => p.id === selectedProdId)
    if (!prod) return
    setLines((prev) => [
      ...prev,
      {
        uid: generateId(),
        productId: prod.id,
        productName: prod.name,
        unitName: prod.baseUnit,
        unitFactor: 1,
        qty: 1,
        unitCost: prod.purchasePrice,
        batchNumber: '',
        productionDate: '',
        expiryDate: '',
      },
    ])
    setSelectedProdId('')
  }

  const updateLine = (uid: string, patch: Partial<PurchaseLine>) => {
    setLines((prev) => prev.map((l) => (l.uid === uid ? { ...l, ...patch } : l)))
  }

  const subtotal = useMemo(
    () => lines.reduce((s, l) => addMoney(s, roundMoney(d(l.qty || 0).times(d(l.unitCost || 0)))), 0),
    [lines]
  )
  const discNum = Number(discount || 0)
  const extraNum = Number(extraExpenses || 0)
  const grandTotal = addMoney(Math.max(0, subMoney(subtotal, discNum)), extraNum)
  const effectivePaid =
    payMode === 'paid' ? grandTotal : payMode === 'credit' ? 0 : Math.min(grandTotal, Math.max(0, Number(partialPaid || 0)))

  const handlePost = async () => {
    if (!supplierId) {
      showToast('يجب اختيار المورد أولاً.', 'error')
      return
    }
    if (!lines.length) {
      showToast('أضف صنفاً واحداً على الأقل.', 'error')
      return
    }
    setSaving(true)
    try {
      const res = await postPurchaseInvoice({
        supplierId,
        supplierInvoiceNumber,
        date,
        paymentMethod: payMode === 'credit' ? 'credit' : payMode === 'partial' ? 'mixed' : paidChannel,
        paidChannel,
        paidAmount: effectivePaid,
        discount: discNum,
        extraExpenses: extraNum,
        notes,
        idempotencyKey,
        items: lines.map((l) => ({
          productId: l.productId,
          unitName: l.unitName,
          unitFactor: l.unitFactor,
          qty: Number(l.qty || 0),
          unitCost: Number(l.unitCost || 0),
          batchNumber: l.batchNumber,
          productionDate: l.productionDate,
          expiryDate: l.expiryDate,
        })),
      })
      showToast(`تم اعتماد فاتورة الشراء ${res.invoice.invoiceNumber} وتحديث المخزون والتشغيلات.`, 'success')
      setLines([])
      setSupplierInvoiceNumber('')
      setDiscount('0')
      setExtraExpenses('0')
      setPartialPaid('')
      setNotes('')
      setIdempotencyKey(generateId())
      setTab('history')
    } catch (err) {
      showToast((err as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="seg-tabs">
        <button type="button" className={`seg-tab ${tab === 'new' ? 'active' : ''}`} onClick={() => setTab('new')}>
          فاتورة شراء جديدة
        </button>
        <button type="button" className={`seg-tab ${tab === 'history' ? 'active' : ''}`} onClick={() => setTab('history')}>
          سجل المشتريات ({invoices.length})
        </button>
      </div>

      {tab === 'new' && (
        <>
          <div className="card">
            <div className="form-row">
              <div className="form-group">
                <label className="form-label">المورد *</label>
                <select className="form-select" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                  <option value="">اختر المورد...</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label className="form-label">التاريخ</label>
                <input type="date" className="form-input" value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">رقم فاتورة المورد (اختياري)</label>
              <input className="form-input" value={supplierInvoiceNumber} onChange={(e) => setSupplierInvoiceNumber(e.target.value)} placeholder="مثال: INV-9821" />
            </div>
          </div>

          <div className="card">
            <div className="row-center">
              <select className="form-select" style={{ flex: 1 }} value={selectedProdId} onChange={(e) => setSelectedProdId(e.target.value)}>
                <option value="">اختر صنفاً لإضافته...</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} ({p.code})</option>
                ))}
              </select>
              <button type="button" className="btn btn-primary" onClick={addLine} disabled={!selectedProdId}>
                <Plus size={18} />
              </button>
            </div>
          </div>

          {lines.map((line) => {
            const units = productUnits.filter((u) => u.productId === line.productId)
            return (
              <div key={line.uid} className="card" style={{ padding: 11 }}>
                <div className="row-between mb-1">
                  <span className="fw-bold text-sm">{line.productName}</span>
                  <button
                    type="button"
                    className="btn btn-danger-outline btn-sm"
                    style={{ minWidth: 34, padding: 0 }}
                    onClick={() => setLines((prev) => prev.filter((x) => x.uid !== line.uid))}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
                <div className="form-row">
                  <div className="form-group" style={{ marginBottom: 6 }}>
                    <label className="text-xs muted">الوحدة</label>
                    <select
                      className="form-select"
                      style={{ minHeight: 38 }}
                      value={line.unitName}
                      onChange={(e) => {
                        const u = units.find((x) => x.unitName === e.target.value)
                        if (u) updateLine(line.uid, { unitName: u.unitName, unitFactor: u.factorToBase })
                      }}
                    >
                      {units.map((u) => (
                        <option key={u.id} value={u.unitName}>{u.unitName}</option>
                      ))}
                    </select>
                  </div>
                  <div className="form-group" style={{ marginBottom: 6 }}>
                    <label className="text-xs muted">الكمية</label>
                    <input type="number" step="any" min="0.0001" className="form-input" style={{ minHeight: 38 }} value={line.qty} onChange={(e) => updateLine(line.uid, { qty: Number(e.target.value) })} />
                  </div>
                </div>
                <div className="form-row">
                  <div className="form-group" style={{ marginBottom: 6 }}>
                    <label className="text-xs muted">سعر الشراء للوحدة</label>
                    <input type="number" step="0.01" min="0" className="form-input" style={{ minHeight: 38 }} value={line.unitCost} onChange={(e) => updateLine(line.uid, { unitCost: Number(e.target.value) })} />
                  </div>
                  <div className="form-group" style={{ marginBottom: 6 }}>
                    <label className="text-xs muted">رقم التشغيلة</label>
                    <input className="form-input" style={{ minHeight: 38 }} value={line.batchNumber} onChange={(e) => updateLine(line.uid, { batchNumber: e.target.value })} placeholder="تلقائي" />
                  </div>
                </div>
                <div className="form-row">
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="text-xs muted">تاريخ الإنتاج</label>
                    <input type="date" className="form-input" style={{ minHeight: 38 }} value={line.productionDate} onChange={(e) => updateLine(line.uid, { productionDate: e.target.value })} />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="text-xs muted">تاريخ انتهاء الصلاحية</label>
                    <input type="date" className="form-input" style={{ minHeight: 38 }} value={line.expiryDate} onChange={(e) => updateLine(line.uid, { expiryDate: e.target.value })} />
                  </div>
                </div>
              </div>
            )
          })}

          {lines.length > 0 && (
            <div className="card">
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">خصم الفاتورة (ج.م)</label>
                  <input type="number" step="0.01" min="0" className="form-input" value={discount} onChange={(e) => setDiscount(e.target.value)} />
                </div>
                <div className="form-group">
                  <label className="form-label">مصروفات نقل/مشال (تُحمّل للتكلفة)</label>
                  <input type="number" step="0.01" min="0" className="form-input" value={extraExpenses} onChange={(e) => setExtraExpenses(e.target.value)} />
                </div>
              </div>
              <div className="seg-tabs mb-2">
                <button type="button" className={`seg-tab ${payMode === 'paid' ? 'active' : ''}`} onClick={() => setPayMode('paid')}>نقدي بالكامل</button>
                <button type="button" className={`seg-tab ${payMode === 'partial' ? 'active' : ''}`} onClick={() => setPayMode('partial')}>دفع جزئي</button>
                <button type="button" className={`seg-tab ${payMode === 'credit' ? 'active' : ''}`} onClick={() => setPayMode('credit')}>آجل بالكامل</button>
              </div>
              {payMode === 'partial' && (
                <div className="form-group">
                  <label className="form-label">المبلغ المدفوع للمورد (ج.م)</label>
                  <input type="number" step="0.01" min="0" max={grandTotal} className="form-input" value={partialPaid} onChange={(e) => setPartialPaid(e.target.value)} />
                </div>
              )}
              {payMode !== 'credit' && (
                <div className="form-group">
                  <label className="form-label">طريقة الدفع</label>
                  <select className="form-select" value={paidChannel} onChange={(e) => setPaidChannel(e.target.value as PaidChannel)}>
                    {Object.entries(PAID_CHANNEL_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>{v}</option>
                    ))}
                  </select>
                </div>
              )}
              <div className="form-group">
                <label className="form-label">ملاحظات</label>
                <input className="form-input" value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>

              <div style={{ background: 'var(--brand-50)', padding: 12, borderRadius: 12 }} className="mb-2">
                <div className="row-between fw-bold">
                  <span>إجمالي فاتورة الشراء</span>
                  <span className="num" style={{ fontSize: '1.15rem', color: 'var(--brand-800)' }}>{formatMoney(grandTotal)}</span>
                </div>
                <div className="row-between text-xs muted mt-1">
                  <span>المدفوع: {formatMoney(effectivePaid)}</span>
                  <span>المتبقي للمورد: {formatMoney(subMoney(grandTotal, effectivePaid))}</span>
                </div>
              </div>

              <button type="button" className="btn btn-primary btn-block" disabled={saving} onClick={handlePost}>
                {saving ? 'جارٍ الحفظ...' : 'اعتماد فاتورة الشراء وتوريد المخزون'}
              </button>
            </div>
          )}
        </>
      )}

      {tab === 'history' && (
        <>
          {invoices.length === 0 ? (
            <EmptyState
              icon={<ShoppingBag size={26} />}
              title="لا توجد فواتير مشتريات"
              description="سجّل فواتير الموردين لإضافة التشغيلات وتحديث تكلفة المخزون وحساب الموردين."
              action={
                <button type="button" className="btn btn-primary" onClick={() => setTab('new')}>
                  <Plus size={18} /> تسجيل فاتورة شراء
                </button>
              }
            />
          ) : (
            <div className="list-stack">
              {invoices.map((inv) => (
                <div key={inv.id} className="card clickable" style={{ padding: 12 }} onClick={() => setViewing(inv)}>
                  <div className="row-between">
                    <div>
                      <div className="fw-bold text-sm">{inv.invoiceNumber}</div>
                      <div className="text-xs muted">{inv.supplierName} • {formatDateAr(inv.date)}</div>
                    </div>
                    <div style={{ textAlign: 'left' }}>
                      <div className="fw-bold text-sm num">{formatMoney(inv.total)}</div>
                      <span className={`badge ${inv.status === 'cancelled' ? 'badge-red' : inv.remainingAmount > 0 ? 'badge-amber' : 'badge-green'}`}>
                        {inv.status === 'cancelled' ? 'ملغية' : inv.remainingAmount > 0 ? `آجل (${formatMoney(inv.remainingAmount, false)})` : 'مدفوعة'}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {viewing && (
        <PurchaseDetailModal
          invoice={viewing}
          onClose={() => setViewing(null)}
          onCancel={() => {
            setCancelTarget(viewing)
            setViewing(null)
          }}
          onReturn={() => {
            setReturnTarget(viewing)
            setViewing(null)
          }}
        />
      )}

      {cancelTarget && (
        <CancelReasonModal
          title={`إلغاء فاتورة شراء ${cancelTarget.invoiceNumber}`}
          subtitle="لا يمكن إلغاء الفاتورة إلا إذا كانت كامل كميات التشغيلات الواردة بها لم تُصرف بعد."
          onClose={() => setCancelTarget(null)}
          onConfirm={async (reason) => {
            try {
              await cancelPurchaseInvoice(cancelTarget.id, reason)
              showToast('تم إلغاء فاتورة الشراء وعكس الحركات.', 'success')
              setCancelTarget(null)
            } catch (err) {
              showToast((err as Error).message, 'error')
            }
          }}
        />
      )}

      {returnTarget && (
        <PurchaseReturnModal
          invoice={returnTarget}
          onClose={() => setReturnTarget(null)}
          onDone={(num) => {
            setReturnTarget(null)
            showToast(`تم تسجيل مرتجع الشراء ${num}.`, 'success')
          }}
        />
      )}
    </div>
  )
}

function PurchaseDetailModal({
  invoice,
  onClose,
  onCancel,
  onReturn,
}: {
  invoice: PurchaseInvoice
  onClose: () => void
  onCancel: () => void
  onReturn: () => void
}) {
  const items = useLiveQuery(() => db.purchaseInvoiceItems.where('invoiceId').equals(invoice.id).toArray(), [invoice.id]) ?? []
  return (
    <Modal open title={`فاتورة شراء ${invoice.invoiceNumber}`} onClose={onClose}>
      <div className="text-xs muted mb-2">
        المورد: <strong>{invoice.supplierName}</strong> • التاريخ: {formatDateAr(invoice.date)}
        {invoice.supplierInvoiceNumber && ` • فاتورة مورد: ${invoice.supplierInvoiceNumber}`}
      </div>
      {invoice.status === 'cancelled' && (
        <div className="alert-box alert-danger mb-2">ملغية — السبب: {invoice.cancelReason}</div>
      )}
      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>الصنف</th>
              <th>الكمية</th>
              <th>تكلفة صافية</th>
              <th>التشغيلة</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.id}>
                <td className="fw-semi">{it.productName}</td>
                <td className="num">{formatQty(it.qty)} {it.unitName}</td>
                <td className="num">{formatMoney(it.effectiveUnitCostBase)}</td>
                <td>{it.batchNumber}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2" style={{ background: 'var(--surface-alt)', padding: 12, borderRadius: 12 }}>
        <div className="row-between fw-bold"><span>الإجمالي</span><span className="num">{formatMoney(invoice.total)}</span></div>
        <div className="row-between text-xs mt-1"><span>المدفوع</span><span className="num">{formatMoney(invoice.paidAmount)}</span></div>
        <div className="row-between text-xs"><span>المتبقي</span><span className="num">{formatMoney(invoice.remainingAmount)}</span></div>
      </div>
      {invoice.status !== 'cancelled' && (
        <div className="form-row mt-2">
          <button type="button" className="btn btn-secondary btn-sm" onClick={onReturn}><RotateCcw size={15} /> مرتجع شراء</button>
          {invoice.returnedAmount === 0 && (
            <button type="button" className="btn btn-danger-outline btn-sm" onClick={onCancel}><Ban size={15} /> إلغاء الفاتورة</button>
          )}
        </div>
      )}
    </Modal>
  )
}

function PurchaseReturnModal({
  invoice,
  onClose,
  onDone,
}: {
  invoice: PurchaseInvoice
  onClose: () => void
  onDone: (num: string) => void
}) {
  const { showToast } = useToast()
  const items = useLiveQuery(() => db.purchaseInvoiceItems.where('invoiceId').equals(invoice.id).toArray(), [invoice.id]) ?? []
  const [qtys, setQtys] = useState<Record<string, string>>({})
  const [reason, setReason] = useState('')
  const [refundMethod, setRefundMethod] = useState<'account' | 'cash'>('account')
  const [saving, setSaving] = useState(false)

  const handleSave = async () => {
    setSaving(true)
    try {
      const payloadItems = items
        .map((it: PurchaseInvoiceItem) => ({ invoiceItemId: it.id, returnQtyBase: Number(qtys[it.id] || 0) }))
        .filter((x) => x.returnQtyBase > 0)
      const doc = await recordPurchaseReturn({
        originalInvoiceId: invoice.id,
        reason,
        refundMethod,
        paidChannel: 'cash',
        items: payloadItems,
      })
      onDone(doc.returnNumber)
    } catch (err) {
      showToast((err as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      title={`مرتجع شراء - ${invoice.invoiceNumber}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={onClose}>إلغاء</button>
          <button type="button" className="btn btn-primary" style={{ flex: 2 }} disabled={saving} onClick={handleSave}>اعتماد المرتجع</button>
        </>
      }
    >
      <div className="list-stack mb-2">
        {items.map((it) => (
          <div key={it.id} className="card" style={{ padding: 10 }}>
            <div className="row-between mb-1">
              <span className="fw-bold text-sm">{it.productName}</span>
              <span className="text-xs muted">المتبقي: {formatQty(it.qtyBase - it.returnedQtyBase)}</span>
            </div>
            <input
              type="number"
              step="any"
              min="0"
              className="form-input"
              placeholder="الكمية المرتجعة بالوحدة الأساسية"
              value={qtys[it.id] ?? ''}
              onChange={(e) => setQtys((p) => ({ ...p, [it.id]: e.target.value }))}
            />
          </div>
        ))}
      </div>
      <div className="form-group">
        <label className="form-label">طريقة التسوية</label>
        <select className="form-select" value={refundMethod} onChange={(e) => setRefundMethod(e.target.value as 'account' | 'cash')}>
          <option value="account">خصم من مستحقات المورد</option>
          <option value="cash">استرداد نقدي للخزنة</option>
        </select>
      </div>
      <div className="form-group">
        <label className="form-label">سبب المرتجع *</label>
        <input className="form-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثال: صلاحية قريبة / عيب بالعبوة" />
      </div>
    </Modal>
  )
}
