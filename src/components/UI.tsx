import React, { createContext, useCallback, useContext, useState } from 'react'
import { AlertCircle, CheckCircle2, Delete, Info, Lock, X } from 'lucide-react'
import { verifyPin } from '../utils/crypto'

// ---------------- Toast Context ----------------
interface ToastItem {
  id: number
  type: 'success' | 'error' | 'info'
  message: string
}

interface ToastCtx {
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
}

const ToastContext = createContext<ToastCtx>({ showToast: () => {} })

export function useToast() {
  return useContext(ToastContext)
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([])

  const showToast = useCallback((message: string, type: 'success' | 'error' | 'info' = 'success') => {
    const id = Date.now() + Math.floor(Math.random() * 1000)
    setToasts((prev) => [...prev.slice(-2), { id, type, message }])
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 3400)
  }, [])

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div className="toast-container" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.type}`} onClick={() => setToasts((p) => p.filter((x) => x.id !== t.id))}>
            {t.type === 'success' && <CheckCircle2 size={18} />}
            {t.type === 'error' && <AlertCircle size={18} />}
            {t.type === 'info' && <Info size={18} />}
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

// ---------------- Bottom Sheet Modal ----------------
export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  printable,
}: {
  open: boolean
  title: string
  onClose: () => void
  children: React.ReactNode
  footer?: React.ReactNode
  printable?: boolean
}) {
  if (!open) return null
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className={`modal-sheet ${printable ? 'printable-area' : ''}`} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header no-print">
          <h3 className="modal-title">{title}</h3>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            style={{ minWidth: 36, padding: 0 }}
            onClick={onClose}
            aria-label="إغلاق"
          >
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer no-print">{footer}</div>}
      </div>
    </div>
  )
}

// ---------------- Confirm Dialog ----------------
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'تأكيد',
  danger = false,
  onConfirm,
  onCancel,
}: {
  open: boolean
  title: string
  message: string
  confirmLabel?: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={onCancel}>
            إلغاء
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            style={{ flex: 1 }}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <p style={{ margin: 0, lineHeight: 1.7 }}>{message}</p>
    </Modal>
  )
}

// ---------------- Empty State ----------------
export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: React.ReactNode
  title: string
  description: string
  action?: React.ReactNode
}) {
  return (
    <div className="empty-state card">
      <div className="empty-icon">{icon}</div>
      <div className="fw-bold" style={{ color: 'var(--text)', fontSize: '0.98rem' }}>
        {title}
      </div>
      <div className="text-sm" style={{ maxWidth: 280 }}>
        {description}
      </div>
      {action && <div className="mt-1">{action}</div>}
    </div>
  )
}

// ---------------- PIN Lock Screen ----------------
export function PinLockScreen({
  storeName,
  pinHash,
  pinSalt,
  onUnlock,
}: {
  storeName: string
  pinHash: string
  pinSalt: string
  onUnlock: () => void
}) {
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)

  const handleDigit = async (digit: string) => {
    if (checking || pin.length >= 4) return
    const next = pin + digit
    setPin(next)
    setError('')
    if (next.length === 4) {
      setChecking(true)
      const ok = await verifyPin(next, pinSalt, pinHash)
      setChecking(false)
      if (ok) {
        onUnlock()
      } else {
        setError('رمز PIN غير صحيح. حاول مرة أخرى.')
        setPin('')
      }
    }
  }

  return (
    <div className="pin-screen">
      <div
        style={{
          width: 68,
          height: 68,
          borderRadius: 20,
          background: 'rgba(218, 182, 93, 0.16)',
          border: '2px solid var(--gold-400)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 12,
        }}
      >
        <Lock size={30} color="#dab65d" />
      </div>
      <h1 style={{ margin: 0, fontSize: '1.3rem', fontWeight: 800 }}>{storeName}</h1>
      <p style={{ margin: '6px 0 0', fontSize: '0.84rem', color: 'rgba(255,255,255,0.78)' }}>
        أدخل رمز PIN المكون من 4 أرقام لفتح البرنامج
      </p>

      <div className="pin-dots">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className={`pin-dot ${i < pin.length ? 'filled' : ''}`} />
        ))}
      </div>

      {error && (
        <div
          style={{
            marginBottom: 14,
            padding: '6px 14px',
            borderRadius: 10,
            background: 'rgba(198,40,40,0.28)',
            color: '#ffd1d1',
            fontSize: '0.82rem',
            fontWeight: 700,
          }}
        >
          {error}
        </div>
      )}

      <div className="pin-keypad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} type="button" className="pin-key" onClick={() => handleDigit(d)}>
            {d}
          </button>
        ))}
        <button type="button" className="pin-key" style={{ fontSize: '0.85rem' }} onClick={() => setPin('')}>
          مسح
        </button>
        <button type="button" className="pin-key" onClick={() => handleDigit('0')}>
          0
        </button>
        <button
          type="button"
          className="pin-key"
          onClick={() => setPin((p) => p.slice(0, -1))}
          aria-label="حذف رقم"
        >
          <Delete size={22} />
        </button>
      </div>

      <p style={{ marginTop: 24, fontSize: '0.72rem', color: 'rgba(255,255,255,0.6)', textAlign: 'center', maxWidth: 280 }}>
        ملاحظة أمنية: رمز PIN يمثل قفلاً لحماية الوصول للتطبيق فقط، وليس تشفيراً كاملاً للبيانات المخزنة في متصفح الجهاز.
      </p>
    </div>
  )
}
