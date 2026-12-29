import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  Banknote,
  FileText,
  Phone,
  Plus,
  Printer,
  Search,
  Share2,
  Truck,
  Users,
} from 'lucide-react'
import { EmptyState, Modal, useToast } from '../components/UI'
import { db } from '../db/database'
import {
  collectFromCustomer,
  createCustomer,
  createSupplier,
  getPartyStatement,
  paySupplier,
  updateCustomer,
  updateSupplier,
} from '../services/partiesService'
import {
  PAID_CHANNEL_LABELS,
  type Customer,
  type PaidChannel,
  type Supplier,
} from '../types/models'
import { formatDateAr, todayISO } from '../utils/dates'
import { addMoney, formatMoney } from '../utils/math'

export function PartiesPage({ kind }: { kind: 'customer' | 'supplier' }) {
  const isCust = kind === 'customer'
  const { showToast } = useToast()
  const [search, setSearch] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<Customer | Supplier | null>(null)
  const [statementParty, setStatementParty] = useState<Customer | Supplier | null>(null)
  const [paymentParty, setPaymentParty] = useState<Customer | Supplier | null>(null)

  const parties = useLiveQuery(
    () => (isCust ? db.customers.toArray() : db.suppliers.toArray()),
    [isCust]
  ) ?? []
  const partyTxs = useLiveQuery(
    () => db.partyTransactions.where('partyType').equals(kind).toArray(),
    [kind]
  ) ?? []

  const balanceMap = useMemo(() => {
    const m = new Map<string, number>()
    for (const tx of partyTxs) m.set(tx.partyId, addMoney(m.get(tx.partyId) ?? 0, tx.balanceImpact))
    return m
  }, [partyTxs])

  const totalDebt = useMemo(() => {
    let sum = 0
    for (const v of balanceMap.values()) sum = addMoney(sum, v)
    return sum
  }, [balanceMap])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return parties
      .filter((p) => !q || p.name.toLowerCase().includes(q) || p.phone.includes(q))
      .sort((a, b) => (balanceMap.get(b.id) ?? 0) - (balanceMap.get(a.id) ?? 0))
  }, [parties, search, balanceMap])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="hero-card" style={{ padding: 14 }}>
        <div className="text-xs" style={{ color: 'rgba(255,255,255,0.82)' }}>
          {isCust ? 'إجمالي المديونيات لدى العملاء' : 'إجمالي المستحقات للموردين'}
        </div>
        <div className="num fw-bold" style={{ fontSize: '1.55rem', color: '#f3dc97', textAlign: 'right' }}>
          {formatMoney(totalDebt)}
        </div>
        <div className="text-xs" style={{ color: 'rgba(255,255,255,0.72)' }}>
          عدد {isCust ? 'العملاء' : 'الموردين'} المسجلين: {parties.length}
        </div>
      </div>

      <div className="row-center">
        <div className="search-box" style={{ flex: 1 }}>
          <Search size={18} />
          <input
            type="search"
            className="form-input"
            placeholder={isCust ? 'بحث باسم العميل أو رقم الهاتف...' : 'بحث باسم المورد أو رقم الهاتف...'}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setEditing(null)
            setFormOpen(true)
          }}
        >
          <Plus size={18} /> {isCust ? 'عميل' : 'مورد'}
        </button>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={isCust ? <Users size={26} /> : <Truck size={26} />}
          title={isCust ? 'لا يوجد عملاء مسجلون' : 'لا يوجد موردون مسجلون'}
          description={
            isCust
              ? 'أضف عملاء المحل لمتابعة المبيعات الآجلة والتحصيلات وكشف الحساب.'
              : 'أضف الموردين وشركات المبيدات والأسمدة لمتابعة المشتريات والمستحقات.'
          }
          action={
            <button type="button" className="btn btn-primary" onClick={() => setFormOpen(true)}>
              <Plus size={18} /> إضافة {isCust ? 'عميل' : 'مورد'}
            </button>
          }
        />
      ) : (
        <div className="list-stack">
          {filtered.map((p) => {
            const bal = balanceMap.get(p.id) ?? 0
            return (
              <div key={p.id} className="card" style={{ padding: 12 }}>
                <div className="row-between">
                  <div>
                    <div className="fw-bold text-sm">{p.name}</div>
                    {p.phone && (
                      <div className="text-xs muted row-center" style={{ gap: 4 }}>
                        <Phone size={12} /> <span className="num">{p.phone}</span>
                      </div>
                    )}
                    {p.address && <div className="text-xs muted">{p.address}</div>}
                  </div>
                  <div style={{ textAlign: 'left' }}>
                    <div className="text-xs muted">{isCust ? 'عليه' : 'له'}</div>
                    <div className={`fw-bold num ${bal > 0 ? 'danger' : ''}`}>{formatMoney(bal)}</div>
                  </div>
                </div>
                <div className="divider" />
                <div className="row-center" style={{ gap: 6 }}>
                  <button type="button" className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => setPaymentParty(p)}>
                    <Banknote size={14} /> {isCust ? 'تحصيل' : 'سداد'}
                  </button>
                  <button type="button" className="btn btn-secondary btn-sm" style={{ flex: 1 }} onClick={() => setStatementParty(p)}>
                    <FileText size={14} /> كشف حساب
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setEditing(p)
                      setFormOpen(true)
                    }}
                  >
                    تعديل
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {formOpen && (
        <PartyFormModal
          kind={kind}
          party={editing}
          onClose={() => setFormOpen(false)}
          onSaved={(msg) => {
            setFormOpen(false)
            showToast(msg, 'success')
          }}
        />
      )}

      {paymentParty && (
        <PartyPaymentModal
          kind={kind}
          party={paymentParty}
          currentBalance={balanceMap.get(paymentParty.id) ?? 0}
          onClose={() => setPaymentParty(null)}
          onDone={(msg) => {
            setPaymentParty(null)
            showToast(msg, 'success')
          }}
        />
      )}

      {statementParty && (
        <PartyStatementModal
          kind={kind}
          party={statementParty}
          onClose={() => setStatementParty(null)}
        />
      )}
    </div>
  )
}

function PartyFormModal({
  kind,
  party,
  onClose,
  onSaved,
}: {
  kind: 'customer' | 'supplier'
  party: Customer | Supplier | null
  onClose: () => void
  onSaved: (msg: string) => void
}) {
  const isCust = kind === 'customer'
  const { showToast } = useToast()
  const [name, setName] = useState(party?.name ?? '')
  const [phone, setPhone] = useState(party?.phone ?? '')
  const [address, setAddress] = useState(party?.address ?? '')
  const [openingBalance, setOpeningBalance] = useState(String(party?.openingBalance ?? 0))
  const [notes, setNotes] = useState(party?.notes ?? '')
  const [saving, setSaving] = useState(false)

  const handleSave = async () => {
    setSaving(true)
    try {
      if (party) {
        if (isCust) await updateCustomer(party.id, { name, phone, address, notes })
        else await updateSupplier(party.id, { name, phone, address, notes })
        onSaved('تم تحديث البيانات بنجاح.')
      } else {
        if (isCust)
          await createCustomer({ name, phone, address, openingBalance: Number(openingBalance || 0), notes })
        else
          await createSupplier({ name, phone, address, openingBalance: Number(openingBalance || 0), notes })
        onSaved(`تم إضافة ${isCust ? 'العميل' : 'المورد'} بنجاح.`)
      }
    } catch (err) {
      showToast((err as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      title={`${party ? 'تعديل' : 'إضافة'} ${isCust ? 'عميل' : 'مورد'}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={onClose}>إلغاء</button>
          <button type="button" className="btn btn-primary" style={{ flex: 2 }} disabled={saving} onClick={handleSave}>حفظ</button>
        </>
      }
    >
      <div className="form-group">
        <label className="form-label">الاسم *</label>
        <input className="form-input" value={name} onChange={(e) => setName(e.target.value)} placeholder={isCust ? 'اسم العميل أو المزرعة' : 'اسم المورد أو الشركة'} />
      </div>
      <div className="form-group">
        <label className="form-label">رقم الهاتف</label>
        <input className="form-input" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="010..." />
      </div>
      <div className="form-group">
        <label className="form-label">العنوان / القرية / المركز</label>
        <input className="form-input" value={address} onChange={(e) => setAddress(e.target.value)} />
      </div>
      {!party && (
        <div className="form-group">
          <label className="form-label">رصيد أول المدة ({isCust ? 'مديونية سابقة على العميل' : 'مستحقات سابقة للمورد'})</label>
          <input className="form-input" type="number" step="0.01" min="0" value={openingBalance} onChange={(e) => setOpeningBalance(e.target.value)} />
        </div>
      )}
      <div className="form-group">
        <label className="form-label">ملاحظات</label>
        <textarea className="form-textarea" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
    </Modal>
  )
}

function PartyPaymentModal({
  kind,
  party,
  currentBalance,
  onClose,
  onDone,
}: {
  kind: 'customer' | 'supplier'
  party: Customer | Supplier
  currentBalance: number
  onClose: () => void
  onDone: (msg: string) => void
}) {
  const isCust = kind === 'customer'
  const { showToast } = useToast()
  const [amount, setAmount] = useState('')
  const [channel, setChannel] = useState<PaidChannel>('cash')
  const [date, setDate] = useState(todayISO())
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)

  const handleSave = async () => {
    setSaving(true)
    try {
      if (isCust) {
        const ref = await collectFromCustomer({ customerId: party.id, amount: Number(amount), paymentMethod: channel, date, notes })
        onDone(`تم تسجيل سند التحصيل ${ref} وتحديث الخزنة وحساب العميل.`)
      } else {
        const ref = await paySupplier({ supplierId: party.id, amount: Number(amount), paymentMethod: channel, date, notes })
        onDone(`تم تسجيل سند السداد ${ref} وتحديث الخزنة وحساب المورد.`)
      }
    } catch (err) {
      showToast((err as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      title={`${isCust ? 'تحصيل من العميل' : 'سداد للمورد'}: ${party.name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={onClose}>إلغاء</button>
          <button type="button" className="btn btn-primary" style={{ flex: 2 }} disabled={saving} onClick={handleSave}>
            تأكيد {isCust ? 'التحصيل' : 'السداد'}
          </button>
        </>
      }
    >
      <div className="alert-box alert-info mb-2">
        الرصيد الحالي ({isCust ? 'مديونية العميل' : 'مستحق للمورد'}): <strong className="num">{formatMoney(currentBalance)}</strong>
      </div>
      <div className="form-group">
        <label className="form-label">المبلغ (ج.م) *</label>
        <input type="number" step="0.01" min="0.01" className="form-input" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">طريقة الدفع</label>
          <select className="form-select" value={channel} onChange={(e) => setChannel(e.target.value as PaidChannel)}>
            {Object.entries(PAID_CHANNEL_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </div>
        <div className="form-group">
          <label className="form-label">التاريخ</label>
          <input type="date" className="form-input" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>
      <div className="form-group">
        <label className="form-label">ملاحظات</label>
        <input className="form-input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="اختياري..." />
      </div>
    </Modal>
  )
}

function PartyStatementModal({
  kind,
  party,
  onClose,
}: {
  kind: 'customer' | 'supplier'
  party: Customer | Supplier
  onClose: () => void
}) {
  const isCust = kind === 'customer'
  const { showToast } = useToast()
  const rows = useLiveQuery(() => getPartyStatement(kind, party.id, db), [kind, party.id]) ?? []
  const settings = useLiveQuery(() => db.settings.get('app'), [])

  const finalBalance = rows.length ? rows[rows.length - 1].runningBalance : 0

  const handleShare = async () => {
    const text = [
      `${settings?.storeName ?? 'عالم الزراعة'} - كشف حساب ${isCust ? 'عميل' : 'مورد'}`,
      `الاسم: ${party.name}`,
      `الرصيد الحالي: ${formatMoney(finalBalance)}`,
      '---',
      ...rows.map((r) => `${formatDateAr(r.date)} | ${r.description} | الرصيد: ${formatMoney(r.runningBalance, false)}`),
    ].join('\n')
    if (navigator.share) {
      try {
        await navigator.share({ title: `كشف حساب ${party.name}`, text })
      } catch {
        // cancelled
      }
    } else if (navigator.clipboard) {
      await navigator.clipboard.writeText(text)
      showToast('تم نسخ كشف الحساب للمشاركة.', 'info')
    }
  }

  return (
    <Modal
      open
      printable
      title={`كشف حساب: ${party.name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={handleShare}><Share2 size={16} /> مشاركة</button>
          <button type="button" className="btn btn-primary" style={{ flex: 1 }} onClick={() => window.print()}><Printer size={16} /> طباعة / PDF</button>
        </>
      }
    >
      <div style={{ textAlign: 'center', marginBottom: 10 }}>
        <img
          src="./pwa-192x192.png"
          alt={settings?.storeName ?? 'عالم الزراعة'}
          style={{ width: 58, height: 58, objectFit: 'contain', background: '#fff', borderRadius: 12, padding: 3, marginBottom: 4, border: '1px solid var(--border)' }}
        />
        <div className="fw-bold">{settings?.storeName ?? 'عالم الزراعة'}</div>
        <div className="text-sm fw-semi">كشف حساب {isCust ? 'العميل' : 'المورد'}: {party.name}</div>
        {party.phone && <div className="text-xs muted num">{party.phone}</div>}
        <div className="badge badge-gold mt-1">الرصيد الحالي: {formatMoney(finalBalance)}</div>
      </div>

      {rows.length === 0 ? (
        <div className="muted text-sm" style={{ textAlign: 'center', padding: 20 }}>لا توجد حركات مسجلة لهذا الحساب بعد.</div>
      ) : (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>التاريخ</th>
                <th>البيان</th>
                <th>مدين</th>
                <th>دائن</th>
                <th>الرصيد</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{formatDateAr(r.date)}</td>
                  <td style={{ whiteSpace: 'normal', minWidth: 120 }}>{r.description}</td>
                  <td className="num">{r.debit > 0 ? formatMoney(r.debit, false) : '—'}</td>
                  <td className="num">{r.credit > 0 ? formatMoney(r.credit, false) : '—'}</td>
                  <td className="fw-bold num">{formatMoney(r.runningBalance, false)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  )
}
