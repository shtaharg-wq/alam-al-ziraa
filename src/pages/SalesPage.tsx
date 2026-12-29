import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  AlertTriangle,
  Ban,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Share2,
  ShoppingCart,
  Trash2,
} from 'lucide-react'
import { ConfirmDialog, EmptyState, Modal, useToast } from '../components/UI'
import { db } from '../db/database'
import { sortBatchesFEFO } from '../services/inventoryService'
import { cancelSalesInvoice, postSalesInvoice, recordSalesReturn } from '../services/salesService'
import {
  PAID_CHANNEL_LABELS,
  PAYMENT_METHOD_LABELS,
  type PaidChannel,
  type Product,
  type SalesInvoice,
  type SalesInvoiceItem,
} from '../types/models'
import { formatDateAr, todayISO } from '../utils/dates'
import { addMoney, d, formatMoney, formatQty, generateId, mulQty, roundMoney, subMoney } from '../utils/math'

interface CartLine {
  uid: string
  productId: string
  productName: string
  baseUnit: string
  unitName: string
  unitFactor: number
  qty: number
  unitPrice: number
  itemDiscount: number
  preferredBatchId: string
}

export function SalesPage({ initialTab = 'new' }: { initialTab?: string }) {
  const { showToast } = useToast()
  const [tab, setTab] = useState<'new' | 'history'>(initialTab === 'history' ? 'history' : 'new')

  const settings = useLiveQuery(() => db.settings.get('app'), [])
  const products = useLiveQuery(() => db.products.toArray(), []) ?? []
  const productUnits = useLiveQuery(() => db.productUnits.toArray(), []) ?? []
  const batches = useLiveQuery(() => db.batches.toArray(), []) ?? []
  const customers = useLiveQuery(() => db.customers.toArray(), []) ?? []
  const invoices = useLiveQuery(() => db.salesInvoices.orderBy('createdAt').reverse().toArray(), []) ?? []

  // POS Cart state
  const [search, setSearch] = useState('')
  const [cart, setCart] = useState<CartLine[]>([])
  const [customerId, setCustomerId] = useState('')
  const [date, setDate] = useState(todayISO())
  const [invoiceDiscount, setInvoiceDiscount] = useState('0')
  const [payMode, setPayMode] = useState<'paid' | 'credit' | 'partial'>('paid')
  const [paidChannel, setPaidChannel] = useState<PaidChannel>('cash')
  const [partialPaid, setPartialPaid] = useState('')
  const [notes, setNotes] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState(() => generateId())
  const [posting, setPosting] = useState(false)
  const [confirmNegativeOverride, setConfirmNegativeOverride] = useState(false)

  // Receipt / history modals
  const [viewingInvoice, setViewingInvoice] = useState<SalesInvoice | null>(null)
  const [cancelTarget, setCancelTarget] = useState<SalesInvoice | null>(null)
  const [returnTarget, setReturnTarget] = useState<SalesInvoice | null>(null)
  const [historySearch, setHistorySearch] = useState('')

  const stockByProduct = useMemo(() => {
    const m = new Map<string, number>()
    for (const b of batches) m.set(b.productId, (m.get(b.productId) ?? 0) + b.remainingQtyBase)
    return m
  }, [batches])

  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase()
    const active = products.filter((p) => p.isActive)
    if (!q) return active.slice(0, 8)
    return active
      .filter((p) => {
        const matchProd =
          p.name.toLowerCase().includes(q) ||
          p.code.toLowerCase().includes(q) ||
          p.barcode.toLowerCase().includes(q)
        const matchUnitBarcode = productUnits.some(
          (u) => u.productId === p.id && u.barcode && u.barcode.toLowerCase().includes(q)
        )
        return matchProd || matchUnitBarcode
      })
      .slice(0, 12)
  }, [products, productUnits, search])

  const addProductToCart = (p: Product) => {
    const existing = cart.find((c) => c.productId === p.id && c.unitFactor === 1)
    if (existing) {
      setCart((prev) => prev.map((c) => (c.uid === existing.uid ? { ...c, qty: c.qty + 1 } : c)))
    } else {
      setCart((prev) => [
        ...prev,
        {
          uid: generateId(),
          productId: p.id,
          productName: p.name,
          baseUnit: p.baseUnit,
          unitName: p.baseUnit,
          unitFactor: 1,
          qty: 1,
          unitPrice: p.salePrice,
          itemDiscount: 0,
          preferredBatchId: '',
        },
      ])
    }
    setSearch('')
  }

  const updateCartLine = (uid: string, patch: Partial<CartLine>) => {
    setCart((prev) => prev.map((c) => (c.uid === uid ? { ...c, ...patch } : c)))
  }

  // Live totals
  const subtotal = useMemo(
    () => cart.reduce((s, c) => addMoney(s, roundMoney(d(c.qty || 0).times(d(c.unitPrice || 0)))), 0),
    [cart]
  )
  const itemDiscountTotal = useMemo(() => cart.reduce((s, c) => addMoney(s, c.itemDiscount || 0), 0), [cart])
  const invDisc = Number(invoiceDiscount || 0)
  const netBeforeTax = Math.max(0, subMoney(subMoney(subtotal, itemDiscountTotal), invDisc))
  const taxRate = settings?.enableTax ? settings.defaultTaxRate : 0
  const taxAmount = taxRate > 0 ? roundMoney(d(netBeforeTax).times(d(taxRate)).dividedBy(100)) : 0
  const grandTotal = addMoney(netBeforeTax, taxAmount)
  const effectivePaid =
    payMode === 'paid' ? grandTotal : payMode === 'credit' ? 0 : Math.min(grandTotal, Math.max(0, Number(partialPaid || 0)))
  const remaining = subMoney(grandTotal, effectivePaid)

  const checkHasShortage = (): boolean => {
    const requested = new Map<string, number>()
    for (const c of cart) {
      requested.set(c.productId, (requested.get(c.productId) ?? 0) + mulQty(c.qty || 0, c.unitFactor))
    }
    for (const [pid, qty] of requested.entries()) {
      if ((stockByProduct.get(pid) ?? 0) < qty) return true
    }
    return false
  }

  const resetCart = () => {
    setCart([])
    setCustomerId('')
    setDate(todayISO())
    setInvoiceDiscount('0')
    setPayMode('paid')
    setPartialPaid('')
    setNotes('')
    setIdempotencyKey(generateId())
  }

  const handlePost = async (allowOverride = false) => {
    if (!cart.length) {
      showToast('أضف صنفاً واحداً على الأقل للفاتورة.', 'error')
      return
    }
    if ((payMode === 'credit' || payMode === 'partial') && !customerId) {
      showToast('يجب اختيار عميل عند البيع الآجل أو الدفع الجزئي.', 'error')
      return
    }
    if (!allowOverride && checkHasShortage()) {
      if (settings?.allowNegativeStockOverride === false) {
        showToast('الرصيد المتاح غير كافٍ، وتم تعطيل السماح بالبيع بالسالب في الإعدادات.', 'error')
        return
      }
      setConfirmNegativeOverride(true)
      return
    }

    setPosting(true)
    try {
      const res = await postSalesInvoice({
        date,
        customerId: customerId || null,
        paymentMethod: payMode === 'credit' ? 'credit' : payMode === 'partial' ? 'mixed' : paidChannel,
        paidChannel,
        paidAmount: effectivePaid,
        invoiceDiscount: invDisc,
        notes,
        allowNegativeStockOverride: allowOverride,
        idempotencyKey,
        items: cart.map((c) => ({
          productId: c.productId,
          unitName: c.unitName,
          unitFactor: c.unitFactor,
          qty: Number(c.qty || 0),
          unitPrice: Number(c.unitPrice || 0),
          itemDiscount: Number(c.itemDiscount || 0),
          preferredBatchId: c.preferredBatchId || undefined,
        })),
      })
      showToast(
        res.alreadyPosted
          ? `الفاتورة ${res.invoice.invoiceNumber} مسجّلة بالفعل (تم منع التكرار).`
          : `تم اعتماد فاتورة البيع ${res.invoice.invoiceNumber} بنجاح.`,
        'success'
      )
      setViewingInvoice(res.invoice)
      resetCart()
    } catch (err) {
      showToast((err as Error).message, 'error')
    } finally {
      setPosting(false)
      setConfirmNegativeOverride(false)
    }
  }

  const filteredInvoices = useMemo(() => {
    const q = historySearch.trim().toLowerCase()
    if (!q) return invoices
    return invoices.filter(
      (inv) =>
        inv.invoiceNumber.toLowerCase().includes(q) || inv.customerName.toLowerCase().includes(q)
    )
  }, [invoices, historySearch])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="seg-tabs">
        <button type="button" className={`seg-tab ${tab === 'new' ? 'active' : ''}`} onClick={() => setTab('new')}>
          فاتورة بيع جديدة
        </button>
        <button type="button" className={`seg-tab ${tab === 'history' ? 'active' : ''}`} onClick={() => setTab('history')}>
          سجل المبيعات ({invoices.length})
        </button>
      </div>

      {/* TAB 1: QUICK POS */}
      {tab === 'new' && (
        <>
          <div className="card" style={{ padding: 12 }}>
            <div className="search-box">
              <Search size={18} />
              <input
                type="search"
                className="form-input"
                placeholder="ابحث بالاسم أو الكود أو الباركود لإضافة صنف..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && searchResults.length === 1) {
                    e.preventDefault()
                    addProductToCart(searchResults[0])
                  }
                }}
              />
            </div>

            {products.length === 0 ? (
              <div className="text-xs muted mt-2" style={{ textAlign: 'center' }}>
                لا توجد أصناف بعد. أضف أصنافاً من قسم «المخزون» أولاً.
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingTop: 10, scrollbarWidth: 'none' }}>
                {searchResults.map((p) => {
                  const stock = stockByProduct.get(p.id) ?? 0
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => addProductToCart(p)}
                      style={{
                        flexShrink: 0,
                        border: '1px solid var(--border)',
                        background: 'var(--surface-alt)',
                        color: 'var(--text)',
                        borderRadius: 12,
                        padding: '8px 10px',
                        textAlign: 'right',
                        cursor: 'pointer',
                        minWidth: 132,
                        maxWidth: 170,
                        fontFamily: 'var(--font-sans)',
                      }}
                    >
                      <div className="fw-bold text-xs" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {p.name}
                      </div>
                      <div className="row-between mt-1" style={{ gap: 6 }}>
                        <span className="fw-bold text-xs num" style={{ color: 'var(--brand-700)' }}>{formatMoney(p.salePrice, false)}</span>
                        <span className={`badge ${stock <= 0 ? 'badge-red' : 'badge-green'}`} style={{ fontSize: '0.66rem', padding: '1px 6px' }}>
                          {formatQty(stock)}
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          {/* Cart items */}
          {cart.length === 0 ? (
            <EmptyState
              icon={<ShoppingCart size={26} />}
              title="السلة فارغة"
              description="اختر أصنافاً من شريط البحث أعلاه لإنشاء فاتورة بيع سريعة."
            />
          ) : (
            <div className="list-stack">
              {cart.map((line) => {
                const units = productUnits.filter((u) => u.productId === line.productId)
                const availBatches = sortBatchesFEFO(
                  batches.filter((b) => b.productId === line.productId && b.remainingQtyBase > 0)
                )
                const prod = products.find((p) => p.id === line.productId)
                const lineNet = subMoney(roundMoney(d(line.qty || 0).times(d(line.unitPrice || 0))), line.itemDiscount || 0)
                const stockBase = stockByProduct.get(line.productId) ?? 0
                const needBase = mulQty(line.qty || 0, line.unitFactor)

                return (
                  <div key={line.uid} className="card" style={{ padding: 11 }}>
                    <div className="row-between mb-1">
                      <div>
                        <div className="fw-bold text-sm">{line.productName}</div>
                        <div className="text-xs muted">
                          المتاح: {formatQty(stockBase)} {line.baseUnit}
                          {needBase > stockBase && (
                            <span style={{ color: 'var(--danger-600)', fontWeight: 700, marginRight: 6 }}>
                              (يتجاوز الرصيد!)
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-danger-outline btn-sm"
                        style={{ minWidth: 34, padding: 0 }}
                        onClick={() => setCart((prev) => prev.filter((c) => c.uid !== line.uid))}
                        aria-label="حذف"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>

                    <div className="form-row" style={{ gap: 6, marginBottom: 6 }}>
                      <div>
                        <label className="text-xs muted">الوحدة</label>
                        <select
                          className="form-select"
                          style={{ minHeight: 38 }}
                          value={line.unitName}
                          onChange={(e) => {
                            const chosen = units.find((u) => u.unitName === e.target.value)
                            if (!chosen) return
                            const suggestedPrice =
                              chosen.salePrice != null
                                ? chosen.salePrice
                                : roundMoney(d(prod?.salePrice ?? line.unitPrice).times(d(chosen.factorToBase)))
                            updateCartLine(line.uid, {
                              unitName: chosen.unitName,
                              unitFactor: chosen.factorToBase,
                              unitPrice: suggestedPrice,
                            })
                          }}
                        >
                          {units.map((u) => (
                            <option key={u.id} value={u.unitName}>
                              {u.unitName} {!u.isBase ? `(×${u.factorToBase})` : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="text-xs muted">الكمية</label>
                        <input
                          type="number"
                          step="any"
                          min="0.0001"
                          className="form-input"
                          style={{ minHeight: 38 }}
                          value={line.qty}
                          onChange={(e) => updateCartLine(line.uid, { qty: Number(e.target.value) })}
                        />
                      </div>
                    </div>

                    <div className="form-row" style={{ gap: 6 }}>
                      <div>
                        <label className="text-xs muted">سعر البيع</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          className="form-input"
                          style={{ minHeight: 38 }}
                          value={line.unitPrice}
                          onChange={(e) => updateCartLine(line.uid, { unitPrice: Number(e.target.value) })}
                        />
                      </div>
                      <div>
                        <label className="text-xs muted">خصم الصنف (ج.م)</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          className="form-input"
                          style={{ minHeight: 38 }}
                          value={line.itemDiscount}
                          onChange={(e) => updateCartLine(line.uid, { itemDiscount: Number(e.target.value) })}
                        />
                      </div>
                    </div>

                    {availBatches.length > 1 && (
                      <div className="mt-1">
                        <select
                          className="form-select"
                          style={{ minHeight: 34, fontSize: '0.76rem' }}
                          value={line.preferredBatchId}
                          onChange={(e) => updateCartLine(line.uid, { preferredBatchId: e.target.value })}
                        >
                          <option value="">
                            التشغيلة التلقائية (FEFO الأقرب انتهاءً: {availBatches[0].batchNumber})
                          </option>
                          {availBatches.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.batchNumber} • متاح {formatQty(b.remainingQtyBase)} {b.expiryDate ? `• انتهاء ${b.expiryDate}` : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div className="row-between mt-1 text-xs">
                      <span className="muted">صافي الصنف</span>
                      <span className="fw-bold num">{formatMoney(lineNet)}</span>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {/* Checkout panel */}
          {cart.length > 0 && (
            <div className="card">
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">العميل {payMode !== 'paid' ? '*' : '(اختياري للنقدي)'}</label>
                  <select className="form-select" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                    <option value="">عميل نقدي</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label className="form-label">التاريخ</label>
                  <input type="date" className="form-input" value={date} onChange={(e) => setDate(e.target.value)} />
                </div>
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">خصم إضافي على الفاتورة</label>
                  <input type="number" step="0.01" min="0" className="form-input" value={invoiceDiscount} onChange={(e) => setInvoiceDiscount(e.target.value)} />
                </div>
                <div className="form-group">
                  <label className="form-label">وسيلة الدفع</label>
                  <select className="form-select" value={paidChannel} onChange={(e) => setPaidChannel(e.target.value as PaidChannel)}>
                    {Object.entries(PAID_CHANNEL_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>{v}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="seg-tabs mb-2">
                <button type="button" className={`seg-tab ${payMode === 'paid' ? 'active' : ''}`} onClick={() => setPayMode('paid')}>نقدي بالكامل</button>
                <button type="button" className={`seg-tab ${payMode === 'partial' ? 'active' : ''}`} onClick={() => setPayMode('partial')}>دفع جزئي</button>
                <button type="button" className={`seg-tab ${payMode === 'credit' ? 'active' : ''}`} onClick={() => setPayMode('credit')}>آجل بالكامل</button>
              </div>

              {payMode === 'partial' && (
                <div className="form-group">
                  <label className="form-label">المبلغ المدفوع الآن (ج.م) *</label>
                  <input type="number" step="0.01" min="0" max={grandTotal} className="form-input" value={partialPaid} onChange={(e) => setPartialPaid(e.target.value)} placeholder="0.00" />
                </div>
              )}

              <div className="form-group">
                <label className="form-label">ملاحظات الفاتورة</label>
                <input className="form-input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="اختياري..." />
              </div>

              <div style={{ background: 'var(--brand-50)', borderRadius: 12, padding: 12, border: '1px solid var(--border)' }} className="mb-2">
                <div className="row-between text-xs muted"><span>الإجمالي قبل الخصم</span><span className="num">{formatMoney(subtotal)}</span></div>
                {(itemDiscountTotal > 0 || invDisc > 0) && (
                  <div className="row-between text-xs muted"><span>إجمالي الخصومات</span><span className="num">-{formatMoney(addMoney(itemDiscountTotal, invDisc))}</span></div>
                )}
                {taxAmount > 0 && (
                  <div className="row-between text-xs muted"><span>الضريبة ({taxRate}%)</span><span className="num">{formatMoney(taxAmount)}</span></div>
                )}
                <div className="divider" />
                <div className="row-between">
                  <span className="fw-bold">الصافي المطلوب</span>
                  <span className="fw-bold num" style={{ fontSize: '1.22rem', color: 'var(--brand-800)' }}>{formatMoney(grandTotal)}</span>
                </div>
                {remaining > 0 && (
                  <div className="row-between text-xs mt-1">
                    <span className="muted">المدفوع: <strong className="num">{formatMoney(effectivePaid)}</strong></span>
                    <span style={{ color: 'var(--danger-600)', fontWeight: 800 }}>المتبقي آجل: <span className="num">{formatMoney(remaining)}</span></span>
                  </div>
                )}
              </div>

              <button type="button" className="btn btn-primary btn-block" disabled={posting} onClick={() => handlePost(false)}>
                <Plus size={18} /> {posting ? 'جارٍ الاعتماد...' : 'اعتماد وحفظ فاتورة البيع'}
              </button>
            </div>
          )}
        </>
      )}

      {/* TAB 2: SALES HISTORY */}
      {tab === 'history' && (
        <>
          <div className="search-box">
            <Search size={18} />
            <input
              type="search"
              className="form-input"
              placeholder="بحث برقم الفاتورة أو اسم العميل..."
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
            />
          </div>
          {filteredInvoices.length === 0 ? (
            <EmptyState
              icon={<ShoppingCart size={26} />}
              title="لا توجد فواتير مبيعات"
              description="ستظهر هنا جميع فواتير المبيعات المعتمدة والملغية والمرتجعات."
            />
          ) : (
            <div className="list-stack">
              {filteredInvoices.map((inv) => (
                <div key={inv.id} className="card clickable" style={{ padding: 12 }} onClick={() => setViewingInvoice(inv)}>
                  <div className="row-between">
                    <div>
                      <div className="fw-bold text-sm">{inv.invoiceNumber}</div>
                      <div className="text-xs muted">{inv.customerName} • {formatDateAr(inv.date)}</div>
                    </div>
                    <div style={{ textAlign: 'left' }}>
                      <div className="fw-bold text-sm num">{formatMoney(inv.total)}</div>
                      <span
                        className={`badge ${
                          inv.status === 'cancelled'
                            ? 'badge-red'
                            : inv.status === 'returned'
                              ? 'badge-amber'
                              : inv.remainingAmount > 0
                                ? 'badge-gold'
                                : 'badge-green'
                        }`}
                      >
                        {inv.status === 'cancelled'
                          ? 'ملغية'
                          : inv.status === 'returned'
                            ? 'مرتجع كامل'
                            : inv.status === 'partial_return'
                              ? 'مرتجع جزئي'
                              : inv.remainingAmount > 0
                                ? `آجل (${formatMoney(inv.remainingAmount, false)})`
                                : 'مدفوعة'}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* Negative Stock Override Confirmation */}
      <ConfirmDialog
        open={confirmNegativeOverride}
        title="تحذير: تجاوز الرصيد المتاح"
        message="كمية أحد الأصناف تتجاوز الرصيد المتوفر حالياً بالمخزن. هل أنت متأكد من رغبتك في إتمام البيع بإذن إداري؟ سيتم تسجيل التحذير في سجل المراجعة."
        confirmLabel="موافقة إدارية ومتابعة"
        danger
        onConfirm={() => handlePost(true)}
        onCancel={() => setConfirmNegativeOverride(false)}
      />

      {/* Invoice Viewer & Printable Receipt */}
      {viewingInvoice && (
        <SalesInvoiceDetailModal
          invoice={viewingInvoice}
          storeName={settings?.storeName ?? 'عالم الزراعة'}
          storePhone={settings?.storePhone ?? ''}
          storeAddress={settings?.storeAddress ?? ''}
          receiptFooter={settings?.receiptFooter ?? ''}
          onClose={() => setViewingInvoice(null)}
          onCancel={() => {
            setCancelTarget(viewingInvoice)
            setViewingInvoice(null)
          }}
          onReturn={() => {
            setReturnTarget(viewingInvoice)
            setViewingInvoice(null)
          }}
        />
      )}

      {/* Cancel Invoice Modal */}
      {cancelTarget && (
        <CancelReasonModal
          title={`إلغاء فاتورة بيع ${cancelTarget.invoiceNumber}`}
          subtitle="لن يتم حذف الفاتورة، بل سيتم إنشاء حركات عكسية موثقة للمخزون والخزنة وحساب العميل."
          onClose={() => setCancelTarget(null)}
          onConfirm={async (reason) => {
            try {
              await cancelSalesInvoice(cancelTarget.id, reason)
              showToast(`تم إلغاء الفاتورة ${cancelTarget.invoiceNumber} وعكس جميع الحركات بنجاح.`, 'success')
              setCancelTarget(null)
            } catch (err) {
              showToast((err as Error).message, 'error')
            }
          }}
        />
      )}

      {/* Sales Return Modal */}
      {returnTarget && (
        <SalesReturnModal
          invoice={returnTarget}
          onClose={() => setReturnTarget(null)}
          onDone={(num) => {
            setReturnTarget(null)
            showToast(`تم تسجيل مرتجع البيع ${num} بنجاح.`, 'success')
          }}
        />
      )}
    </div>
  )
}

function SalesInvoiceDetailModal({
  invoice,
  storeName,
  storePhone,
  storeAddress,
  receiptFooter,
  onClose,
  onCancel,
  onReturn,
}: {
  invoice: SalesInvoice
  storeName: string
  storePhone: string
  storeAddress: string
  receiptFooter: string
  onClose: () => void
  onCancel: () => void
  onReturn: () => void
}) {
  const { showToast } = useToast()
  const items = useLiveQuery(() => db.salesInvoiceItems.where('invoiceId').equals(invoice.id).toArray(), [invoice.id]) ?? []

  const handleShare = async () => {
    const lines = [
      `${storeName} - فاتورة بيع ${invoice.invoiceNumber}`,
      `التاريخ: ${formatDateAr(invoice.date)}`,
      `العميل: ${invoice.customerName}`,
      '---',
      ...items.map((i) => `${i.productName}: ${formatQty(i.qty)} ${i.unitName} × ${formatMoney(i.unitPrice, false)} = ${formatMoney(i.lineTotal)}`),
      '---',
      `الإجمالي: ${formatMoney(invoice.total)}`,
      `المدفوع: ${formatMoney(invoice.paidAmount)}`,
      invoice.remainingAmount > 0 ? `المتبقي: ${formatMoney(invoice.remainingAmount)}` : '',
    ]
      .filter(Boolean)
      .join('\n')

    if (navigator.share) {
      try {
        await navigator.share({ title: `فاتورة ${invoice.invoiceNumber}`, text: lines })
      } catch {
        // User cancelled share
      }
    } else if (navigator.clipboard) {
      await navigator.clipboard.writeText(lines)
      showToast('تم نسخ ملخص الفاتورة للمشاركة.', 'info')
    }
  }

  return (
    <Modal
      open
      printable
      title={`فاتورة بيع ${invoice.invoiceNumber}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={handleShare} title="مشاركة">
            <Share2 size={17} /> مشاركة
          </button>
          <button type="button" className="btn btn-primary" style={{ flex: 1 }} onClick={() => window.print()}>
            <Printer size={17} /> طباعة / PDF
          </button>
        </>
      }
    >
      <div style={{ textAlign: 'center', marginBottom: 12 }}>
        <img
          src="./pwa-192x192.png"
          alt={storeName}
          style={{ width: 64, height: 64, objectFit: 'contain', background: '#fff', borderRadius: 12, padding: 3, marginBottom: 4, border: '1px solid var(--border)' }}
        />
        <div className="fw-bold" style={{ fontSize: '1.1rem', color: 'var(--brand-800)' }}>{storeName}</div>
        {storePhone && <div className="text-xs muted">{storePhone}</div>}
        {storeAddress && <div className="text-xs muted">{storeAddress}</div>}
        <div className="fw-bold text-sm mt-1">فاتورة بيع: {invoice.invoiceNumber}</div>
        <div className="text-xs muted">التاريخ: {formatDateAr(invoice.date)} • العميل: {invoice.customerName}</div>
        {invoice.status === 'cancelled' && (
          <div className="alert-box alert-danger mt-1" style={{ justifyContent: 'center' }}>
            <AlertTriangle size={16} /> فاتورة ملغية — السبب: {invoice.cancelReason}
          </div>
        )}
      </div>

      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>الصنف</th>
              <th>الكمية</th>
              <th>السعر</th>
              <th>الصافي</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id}>
                <td>
                  <div className="fw-semi">{item.productName}</div>
                  {item.returnedQtyBase > 0 && (
                    <div className="text-xs" style={{ color: 'var(--warning-700)' }}>
                      مرتجع: {formatQty(item.returnedQtyBase)} أساسي
                    </div>
                  )}
                </td>
                <td className="num">{formatQty(item.qty)} {item.unitName}</td>
                <td className="num">{formatMoney(item.unitPrice, false)}</td>
                <td className="fw-bold num">{formatMoney(item.lineTotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-2" style={{ background: 'var(--surface-alt)', padding: 12, borderRadius: 12 }}>
        <div className="row-between text-xs"><span>الإجمالي</span><span className="num">{formatMoney(invoice.subtotal)}</span></div>
        {(invoice.itemDiscountTotal > 0 || invoice.invoiceDiscount > 0) && (
          <div className="row-between text-xs"><span>الخصومات</span><span className="num">-{formatMoney(addMoney(invoice.itemDiscountTotal, invoice.invoiceDiscount))}</span></div>
        )}
        {invoice.taxAmount > 0 && (
          <div className="row-between text-xs"><span>الضريبة ({invoice.taxRate}%)</span><span className="num">{formatMoney(invoice.taxAmount)}</span></div>
        )}
        <div className="divider" />
        <div className="row-between fw-bold"><span>الإجمالي النهائي</span><span className="num">{formatMoney(invoice.total)}</span></div>
        <div className="row-between text-xs mt-1"><span>المدفوع ({PAYMENT_METHOD_LABELS[invoice.paymentMethod]})</span><span className="num">{formatMoney(invoice.paidAmount)}</span></div>
        <div className="row-between text-xs"><span>المتبقي</span><span className="num">{formatMoney(invoice.remainingAmount)}</span></div>
        {invoice.returnedAmount > 0 && (
          <div className="row-between text-xs" style={{ color: 'var(--warning-700)' }}>
            <span>إجمالي المرتجعات</span><span className="num">{formatMoney(invoice.returnedAmount)}</span>
          </div>
        )}
      </div>

      {/* Internal profit info (hidden on print!) */}
      <div className="no-print alert-box alert-info mt-2 text-xs" style={{ justifyContent: 'space-between' }}>
        <span>تكلفة البضاعة (COGS): <strong className="num">{formatMoney(invoice.cogsTotal)}</strong></span>
        <span>الربح: <strong className="num">{formatMoney(invoice.grossProfit)}</strong></span>
      </div>

      {receiptFooter && (
        <div className="text-xs muted mt-2" style={{ textAlign: 'center' }}>{receiptFooter}</div>
      )}

      {invoice.status !== 'cancelled' && (
        <div className="no-print form-row mt-2">
          <button type="button" className="btn btn-secondary btn-sm" onClick={onReturn}>
            <RotateCcw size={15} /> مرتجع بيع
          </button>
          {invoice.returnedAmount === 0 && (
            <button type="button" className="btn btn-danger-outline btn-sm" onClick={onCancel}>
              <Ban size={15} /> إلغاء الفاتورة
            </button>
          )}
        </div>
      )}
    </Modal>
  )
}

export function CancelReasonModal({
  title,
  subtitle,
  onClose,
  onConfirm,
}: {
  title: string
  subtitle: string
  onClose: () => void
  onConfirm: (reason: string) => Promise<void>
}) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={onClose}>تراجع</button>
          <button
            type="button"
            className="btn btn-danger"
            style={{ flex: 2 }}
            disabled={busy || !reason.trim()}
            onClick={async () => {
              setBusy(true)
              await onConfirm(reason)
              setBusy(false)
            }}
          >
            تأكيد الإلغاء وعكس القيود
          </button>
        </>
      }
    >
      <p className="text-xs muted" style={{ marginTop: 0 }}>{subtitle}</p>
      <div className="form-group">
        <label className="form-label">سبب الإلغاء *</label>
        <textarea className="form-textarea" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="اكتب سبب الإلغاء للتوثيق..." />
      </div>
    </Modal>
  )
}

function SalesReturnModal({
  invoice,
  onClose,
  onDone,
}: {
  invoice: SalesInvoice
  onClose: () => void
  onDone: (num: string) => void
}) {
  const { showToast } = useToast()
  const items = useLiveQuery(() => db.salesInvoiceItems.where('invoiceId').equals(invoice.id).toArray(), [invoice.id]) ?? []
  const [qtys, setQtys] = useState<Record<string, string>>({})
  const [reason, setReason] = useState('')
  const [refundMethod, setRefundMethod] = useState<'cash' | 'account'>(invoice.customerId ? 'account' : 'cash')
  const [paidChannel, setPaidChannel] = useState<PaidChannel>('cash')
  const [saving, setSaving] = useState(false)

  const handleSave = async () => {
    setSaving(true)
    try {
      const payloadItems = items
        .map((it: SalesInvoiceItem) => ({ invoiceItemId: it.id, returnQtyBase: Number(qtys[it.id] || 0) }))
        .filter((x) => x.returnQtyBase > 0)
      const doc = await recordSalesReturn({
        originalInvoiceId: invoice.id,
        reason,
        refundMethod,
        paidChannel,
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
      title={`مرتجع بيع - ${invoice.invoiceNumber}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={onClose}>إلغاء</button>
          <button type="button" className="btn btn-primary" style={{ flex: 2 }} disabled={saving} onClick={handleSave}>
            اعتماد المرتجع
          </button>
        </>
      }
    >
      <div className="list-stack mb-2">
        {items.map((it) => {
          const maxRet = Math.max(0, it.qtyBase - it.returnedQtyBase)
          return (
            <div key={it.id} className="card" style={{ padding: 10 }}>
              <div className="row-between mb-1">
                <span className="fw-bold text-sm">{it.productName}</span>
                <span className="text-xs muted">المتاح للإرجاع: {formatQty(maxRet)} (أساسي)</span>
              </div>
              <input
                type="number"
                step="any"
                min="0"
                max={maxRet}
                className="form-input"
                placeholder="الكمية المرتجعة بالوحدة الأساسية"
                value={qtys[it.id] ?? ''}
                onChange={(e) => setQtys((p) => ({ ...p, [it.id]: e.target.value }))}
              />
            </div>
          )
        })}
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">طريقة التسوية</label>
          <select className="form-select" value={refundMethod} onChange={(e) => setRefundMethod(e.target.value as 'cash' | 'account')}>
            <option value="cash">رد نقدي من الخزنة</option>
            {invoice.customerId && <option value="account">خصم من حساب العميل</option>}
          </select>
        </div>
        {refundMethod === 'cash' && (
          <div className="form-group">
            <label className="form-label">وسيلة الرد</label>
            <select className="form-select" value={paidChannel} onChange={(e) => setPaidChannel(e.target.value as PaidChannel)}>
              {Object.entries(PAID_CHANNEL_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
        )}
      </div>
      <div className="form-group">
        <label className="form-label">سبب المرتجع *</label>
        <input className="form-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثال: زيادة كمية / عبوة غير مطابقة" />
      </div>
    </Modal>
  )
}
