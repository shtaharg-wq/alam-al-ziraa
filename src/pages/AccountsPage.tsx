import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowDownLeft, ArrowUpRight, Ban, Plus, Receipt, Wallet } from 'lucide-react'
import { EmptyState, Modal, useToast } from '../components/UI'
import { db } from '../db/database'
import {
  cancelExpense,
  createExpenseCategory,
  recordExpense,
  recordManualCashMovement,
} from '../services/cashService'
import {
  CASH_TX_TYPE_LABELS,
  PAID_CHANNEL_LABELS,
  type PaidChannel,
} from '../types/models'
import { formatDateAr, todayISO } from '../utils/dates'
import { addMoney, formatMoney, subMoney } from '../utils/math'
import { CancelReasonModal } from './SalesPage'

export function AccountsPage({ initialTab = 'cash' }: { initialTab?: string }) {
  const { showToast } = useToast()
  const [tab, setTab] = useState<'cash' | 'expenses'>(initialTab === 'expense' ? 'expenses' : 'cash')
  const [cashModalOpen, setCashModalOpen] = useState(false)
  const [expenseModalOpen, setExpenseModalOpen] = useState(initialTab === 'expense')
  const [cancelExpId, setCancelExpId] = useState<string | null>(null)
  const [dateFilter, setDateFilter] = useState('')

  const cashTxs = useLiveQuery(() => db.cashTransactions.orderBy('createdAt').reverse().toArray(), []) ?? []
  const expenses = useLiveQuery(() => db.expenses.orderBy('createdAt').reverse().toArray(), []) ?? []
  const expenseCategories = useLiveQuery(() => db.expenseCategories.toArray(), []) ?? []

  const { cashBalance, totalIn, totalOut } = useMemo(() => {
    let bal = 0
    let tIn = 0
    let tOut = 0
    for (const tx of cashTxs) {
      if (tx.direction === 'in') {
        bal = addMoney(bal, tx.amount)
        tIn = addMoney(tIn, tx.amount)
      } else {
        bal = subMoney(bal, tx.amount)
        tOut = addMoney(tOut, tx.amount)
      }
    }
    return { cashBalance: bal, totalIn: tIn, totalOut: tOut }
  }, [cashTxs])

  const filteredCash = useMemo(
    () => (dateFilter ? cashTxs.filter((c) => c.date === dateFilter) : cashTxs),
    [cashTxs, dateFilter]
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="hero-card">
        <div className="row-between">
          <span className="text-xs" style={{ color: 'rgba(255,255,255,0.82)', display: 'flex', alignItems: 'center', gap: 5 }}>
            <Wallet size={15} color="#dab65d" /> رصيد الخزنة الحالي (النقد المتاح)
          </span>
        </div>
        <div className="num fw-bold" style={{ fontSize: '1.75rem', color: '#fff', textAlign: 'right' }}>
          {formatMoney(cashBalance)}
        </div>
        <div className="kpi-grid-2 mt-2" style={{ paddingTop: 8, borderTop: '1px solid rgba(255,255,255,0.16)' }}>
          <div>
            <div className="text-xs" style={{ color: 'rgba(255,255,255,0.72)' }}>إجمالي المقبوضات</div>
            <div className="num fw-bold" style={{ color: '#9df0b9', textAlign: 'right' }}>{formatMoney(totalIn)}</div>
          </div>
          <div>
            <div className="text-xs" style={{ color: 'rgba(255,255,255,0.72)' }}>إجمالي المدفوعات</div>
            <div className="num fw-bold" style={{ color: '#ffb3b3', textAlign: 'right' }}>{formatMoney(totalOut)}</div>
          </div>
        </div>
      </div>

      <div className="form-row">
        <button type="button" className="btn btn-primary" onClick={() => setExpenseModalOpen(true)}>
          <Plus size={17} /> تسجيل مصروف
        </button>
        <button type="button" className="btn btn-gold" onClick={() => setCashModalOpen(true)}>
          <Wallet size={17} /> حركة خزنة
        </button>
      </div>

      <div className="seg-tabs">
        <button type="button" className={`seg-tab ${tab === 'cash' ? 'active' : ''}`} onClick={() => setTab('cash')}>
          سجل الخزنة ({cashTxs.length})
        </button>
        <button type="button" className={`seg-tab ${tab === 'expenses' ? 'active' : ''}`} onClick={() => setTab('expenses')}>
          المصروفات ({expenses.length})
        </button>
      </div>

      {tab === 'cash' && (
        <>
          <div className="row-center">
            <input
              type="date"
              className="form-input"
              style={{ flex: 1 }}
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
            />
            {dateFilter && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDateFilter('')}>
                عرض الكل
              </button>
            )}
          </div>

          {filteredCash.length === 0 ? (
            <EmptyState
              icon={<Wallet size={26} />}
              title="لا توجد حركات خزنة"
              description="يمكنك تسجيل رصيد الخزنة الافتتاحي أو إضافة رأس مال أو إجراء عمليات البيع والشراء."
            />
          ) : (
            <div className="list-stack">
              {filteredCash.map((tx) => {
                const isIn = tx.direction === 'in'
                return (
                  <div key={tx.id} className="list-item">
                    <div className="row-center" style={{ minWidth: 0 }}>
                      <div
                        style={{
                          width: 36,
                          height: 36,
                          borderRadius: 10,
                          background: isIn ? 'var(--success-100)' : 'var(--danger-100)',
                          color: isIn ? 'var(--success-700)' : 'var(--danger-700)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        {isIn ? <ArrowDownLeft size={18} /> : <ArrowUpRight size={18} />}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div className="fw-bold text-sm" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {tx.description}
                        </div>
                        <div className="text-xs muted">
                          {CASH_TX_TYPE_LABELS[tx.type]} • {PAID_CHANNEL_LABELS[tx.paymentMethod]} • {formatDateAr(tx.date)}
                        </div>
                      </div>
                    </div>
                    <div className="fw-bold num" style={{ color: isIn ? 'var(--success-700)' : 'var(--danger-600)', flexShrink: 0 }}>
                      {isIn ? '+' : '-'}{formatMoney(tx.amount, false)}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {tab === 'expenses' && (
        <>
          {expenses.length === 0 ? (
            <EmptyState
              icon={<Receipt size={26} />}
              title="لا توجد مصروفات مسجلة"
              description="سجّل مصروفات الكهرباء والإيجار والنقل والمرتبات لحساب صافي الربح الحقيقي."
            />
          ) : (
            <div className="list-stack">
              {expenses.map((exp) => (
                <div key={exp.id} className="card" style={{ padding: 12 }}>
                  <div className="row-between">
                    <div>
                      <div className="fw-bold text-sm">{exp.description}</div>
                      <div className="text-xs muted">
                        {exp.categoryName} • {PAID_CHANNEL_LABELS[exp.paymentMethod]} • {formatDateAr(exp.date)}
                      </div>
                    </div>
                    <div style={{ textAlign: 'left' }}>
                      <div className="fw-bold num danger">{formatMoney(exp.amount)}</div>
                      {exp.status === 'cancelled' && <span className="badge badge-red">ملغي</span>}
                    </div>
                  </div>
                  {exp.status === 'posted' && (
                    <div className="mt-1" style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <button type="button" className="btn btn-danger-outline btn-sm" onClick={() => setCancelExpId(exp.id)}>
                        <Ban size={13} /> إلغاء وعكس القيد
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {cashModalOpen && (
        <ManualCashModal
          onClose={() => setCashModalOpen(false)}
          onDone={(msg) => {
            setCashModalOpen(false)
            showToast(msg, 'success')
          }}
        />
      )}

      {expenseModalOpen && (
        <ExpenseModal
          categories={expenseCategories}
          onClose={() => setExpenseModalOpen(false)}
          onDone={(msg) => {
            setExpenseModalOpen(false)
            showToast(msg, 'success')
          }}
        />
      )}

      {cancelExpId && (
        <CancelReasonModal
          title="إلغاء مصروف مسجل"
          subtitle="سيتم إنشاء قيد عكسي لإعادة المبلغ إلى رصيد الخزنة وتعديل صافي الربح."
          onClose={() => setCancelExpId(null)}
          onConfirm={async (reason) => {
            try {
              await cancelExpense(cancelExpId, reason)
              showToast('تم إلغاء المصروف وعكس أثره المالي بنجاح.', 'success')
              setCancelExpId(null)
            } catch (err) {
              showToast((err as Error).message, 'error')
            }
          }}
        />
      )}
    </div>
  )
}

function ManualCashModal({ onClose, onDone }: { onClose: () => void; onDone: (msg: string) => void }) {
  const { showToast } = useToast()
  const [type, setType] = useState<'opening_balance' | 'capital_addition' | 'other_income' | 'owner_withdrawal'>('opening_balance')
  const [amount, setAmount] = useState('')
  const [channel, setChannel] = useState<PaidChannel>('cash')
  const [date, setDate] = useState(todayISO())
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)

  const handleSave = async () => {
    setSaving(true)
    try {
      await recordManualCashMovement({
        type,
        amount: Number(amount),
        paymentMethod: channel,
        date,
        description,
      })
      onDone('تم تسجيل حركة الخزنة بنجاح.')
    } catch (err) {
      showToast((err as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      title="تسجيل حركة خزنة"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={onClose}>إلغاء</button>
          <button type="button" className="btn btn-primary" style={{ flex: 2 }} disabled={saving} onClick={handleSave}>اعتماد الحركة</button>
        </>
      }
    >
      <div className="form-group">
        <label className="form-label">نوع الحركة *</label>
        <select className="form-select" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
          <option value="opening_balance">رصيد خزنة افتتاحي (وارد)</option>
          <option value="capital_addition">إضافة رأس مال (وارد)</option>
          <option value="other_income">إيرادات أخرى (وارد - يُضاف للربح)</option>
          <option value="owner_withdrawal">مسحوبات المالك (صادر - لا يُحسب كمصروف)</option>
        </select>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">المبلغ (ج.م) *</label>
          <input type="number" step="0.01" min="0.01" className="form-input" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="form-group">
          <label className="form-label">التاريخ</label>
          <input type="date" className="form-input" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>
      <div className="form-group">
        <label className="form-label">وسيلة الدفع</label>
        <select className="form-select" value={channel} onChange={(e) => setChannel(e.target.value as PaidChannel)}>
          {Object.entries(PAID_CHANNEL_LABELS).map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>
      </div>
      <div className="form-group">
        <label className="form-label">الوصف *</label>
        <input className="form-input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="مثال: رصيد بداية التشغيل" />
      </div>
    </Modal>
  )
}

function ExpenseModal({
  categories,
  onClose,
  onDone,
}: {
  categories: Array<{ id: string; name: string }>
  onClose: () => void
  onDone: (msg: string) => void
}) {
  const { showToast } = useToast()
  const [categoryId, setCategoryId] = useState(categories[0]?.id ?? '')
  const [newCat, setNewCat] = useState('')
  const [amount, setAmount] = useState('')
  const [channel, setChannel] = useState<PaidChannel>('cash')
  const [date, setDate] = useState(todayISO())
  const [description, setDescription] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)

  const handleAddCat = async () => {
    if (!newCat.trim()) return
    try {
      const created = await createExpenseCategory(newCat.trim())
      setCategoryId(created.id)
      setNewCat('')
      showToast('تم إضافة بند المصروف.', 'success')
    } catch (err) {
      showToast((err as Error).message, 'error')
    }
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      await recordExpense({
        categoryId,
        amount: Number(amount),
        paymentMethod: channel,
        date,
        description,
        notes,
      })
      onDone('تم تسجيل المصروف وخصمه من الخزنة.')
    } catch (err) {
      showToast((err as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      title="تسجيل مصروف جديد"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={onClose}>إلغاء</button>
          <button type="button" className="btn btn-primary" style={{ flex: 2 }} disabled={saving} onClick={handleSave}>حفظ المصروف</button>
        </>
      }
    >
      <div className="form-group">
        <label className="form-label">تصنيف المصروف *</label>
        <select className="form-select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
      </div>
      <div className="row-center mb-2">
        <input className="form-input" style={{ minHeight: 38 }} placeholder="أو أضف تصنيفاً جديداً..." value={newCat} onChange={(e) => setNewCat(e.target.value)} />
        <button type="button" className="btn btn-secondary btn-sm" onClick={handleAddCat}>إضافة</button>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">القيمة (ج.م) *</label>
          <input type="number" step="0.01" min="0.01" className="form-input" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="form-group">
          <label className="form-label">التاريخ</label>
          <input type="date" className="form-input" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>
      <div className="form-group">
        <label className="form-label">طريقة الدفع</label>
        <select className="form-select" value={channel} onChange={(e) => setChannel(e.target.value as PaidChannel)}>
          {Object.entries(PAID_CHANNEL_LABELS).map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>
      </div>
      <div className="form-group">
        <label className="form-label">الوصف *</label>
        <input className="form-input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="مثال: فاتورة كهرباء شهر مارس" />
      </div>
      <div className="form-group">
        <label className="form-label">ملاحظات</label>
        <input className="form-input" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
    </Modal>
  )
}
