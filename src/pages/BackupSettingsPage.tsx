import React, { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  CheckCircle2,
  Database,
  Download,
  Lock,
  ShieldCheck,
  Upload,
} from 'lucide-react'
import { ConfirmDialog, useToast } from '../components/UI'
import { db, getStorageEstimate, requestPersistentStorage } from '../db/database'
import {
  exportBackupJSON,
  restoreBackupPayload,
  validateBackupJSON,
  type BackupValidationResult,
} from '../services/backupService'
import { runIntegrityCheck, type IntegrityReport } from '../services/integrityService'
import { generateSalt, hashPin } from '../utils/crypto'
import { formatDateTimeAr } from '../utils/dates'

export function BackupPage() {
  const { showToast } = useToast()
  const settings = useLiveQuery(() => db.settings.get('app'), [])
  const [storageInfo, setStorageInfo] = useState<{ usageBytes: number; quotaBytes: number; percent: number } | null>(null)
  const [persisted, setPersisted] = useState<boolean | null>(null)
  const [pendingValidation, setPendingValidation] = useState<BackupValidationResult | null>(null)
  const [confirmRestore, setConfirmRestore] = useState(false)
  const [integrity, setIntegrity] = useState<IntegrityReport | null>(null)
  const [offlineStatus, setOfflineStatus] = useState<{ swActive: boolean; cachedFiles: number } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    getStorageEstimate().then(setStorageInfo)
    if (navigator.storage && navigator.storage.persisted) {
      navigator.storage.persisted().then(setPersisted)
    }
    const checkOffline = async () => {
      try {
        const swRegs = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistrations() : []
        const swActive = swRegs.some((r) => Boolean(r.active))
        let cachedFiles = 0
        if ('caches' in window) {
          const keys = await caches.keys()
          for (const key of keys) {
            const cache = await caches.open(key)
            const items = await cache.keys()
            cachedFiles += items.length
          }
        }
        setOfflineStatus({ swActive, cachedFiles })
      } catch {
        setOfflineStatus({ swActive: false, cachedFiles: 0 })
      }
    }
    checkOffline()
  }, [])

  const handleExport = async () => {
    setBusy(true)
    try {
      const { filename } = await exportBackupJSON(db)
      showToast(`تم حفظ النسخة الاحتياطية: ${filename}`, 'success')
    } catch (err) {
      showToast((err as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const text = await file.text()
    const res = await validateBackupJSON(text)
    if (!res.valid) {
      showToast(res.error ?? 'ملف النسخة غير صالح.', 'error')
      setPendingValidation(null)
      return
    }
    setPendingValidation(res)
  }

  const handleRestoreConfirmed = async () => {
    if (!pendingValidation?.payload) return
    setBusy(true)
    try {
      await restoreBackupPayload(pendingValidation.payload, db)
      showToast('تمت استعادة النسخة الاحتياطية والتحقق من البيانات بنجاح.', 'success')
      setPendingValidation(null)
      setConfirmRestore(false)
      const check = await runIntegrityCheck(db)
      setIntegrity(check)
    } catch (err) {
      showToast((err as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleRequestPersist = async () => {
    const res = await requestPersistentStorage()
    setPersisted(res.persisted)
    showToast(
      res.persisted
        ? 'تم تفعيل التخزين الدائم لحماية بيانات IndexedDB من الحذف التلقائي.'
        : 'المتصفح لم يمنح صلاحية التخزين الدائم حالياً. يُرجى المواظبة على النسخ الاحتياطي.',
      res.persisted ? 'success' : 'info'
    )
  }

  const handleCheckIntegrity = async () => {
    const res = await runIntegrityCheck(db)
    setIntegrity(res)
    showToast(res.ok ? 'جميع الأرصدة وحركات المخزون متطابقة تماماً!' : 'تم اكتشاف فروقات تحتاج مراجعة.', res.ok ? 'success' : 'error')
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="card">
        <h2 className="card-title mb-1"><Database size={18} color="var(--brand-700)" /> النسخ الاحتياطي الكامل (JSON)</h2>
        <div className="text-xs muted mb-2">
          تاريخ آخر نسخة احتياطية:{' '}
          <strong>{settings?.lastBackupAt ? formatDateTimeAr(settings.lastBackupAt) : 'لم تُؤخذ بعد'}</strong>
        </div>
        <button type="button" className="btn btn-primary btn-block mb-2" disabled={busy} onClick={handleExport}>
          <Download size={18} /> إنشاء وتحميل نسخة احتياطية كاملة
        </button>

        <label className="btn btn-secondary btn-block" style={{ cursor: 'pointer' }}>
          <Upload size={18} /> استيراد وفحص نسخة احتياطية (JSON)
          <input type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={handleFileSelect} />
        </label>

        {pendingValidation?.valid && pendingValidation.summary && (
          <div className="alert-box alert-success mt-2" style={{ flexDirection: 'column', gap: 6 }}>
            <div className="fw-bold row-center"><CheckCircle2 size={16} /> تم التحقق من سلامة النسخة (Checksum مطابق)</div>
            <div className="text-xs">
              تاريخ التصدير: {formatDateTimeAr(pendingValidation.summary.exportedAt)}
              <br />
              الأصناف: {pendingValidation.summary.products} • المبيعات: {pendingValidation.summary.salesInvoices} • المشتريات: {pendingValidation.summary.purchaseInvoices}
              <br />
              العملاء: {pendingValidation.summary.customers} • الموردين: {pendingValidation.summary.suppliers} • إجمالي السجلات: {pendingValidation.summary.totalRecords}
            </div>
            <button type="button" className="btn btn-danger btn-sm mt-1" onClick={() => setConfirmRestore(true)}>
              استعادة هذه النسخة الآن
            </button>
          </div>
        )}
      </div>

      {/* Integrity Check */}
      <div className="card">
        <h2 className="card-title mb-1"><ShieldCheck size={18} color="var(--brand-700)" /> فحص سلامة وتطابق الحسابات</h2>
        <p className="text-xs muted" style={{ marginTop: 0 }}>
          يتحقق من تطابق أرصدة التشغيلات مع سجل حركات المخزون، ومن عدم وجود فواتير ناقصة، ويعيد حساب الخزنة والمديونيات من السجل المحاسبي.
        </p>
        <button type="button" className="btn btn-secondary btn-block" onClick={handleCheckIntegrity}>
          تشغيل فحص المطابقة الآن
        </button>
        {integrity && (
          <div className={`alert-box mt-2 text-xs ${integrity.ok ? 'alert-success' : 'alert-danger'}`} style={{ flexDirection: 'column', gap: 4 }}>
            <div className="fw-bold">{integrity.ok ? 'البيانات سليمة ومتطابقة 100%' : 'تم رصد أخطاء مطابقة!'}</div>
            <div>فروقات المخزون: {integrity.stockDiscrepancies.length} • فواتير غير مكتملة: {integrity.invoiceCountMismatch.length}</div>
          </div>
        )}
      </div>

      {/* Storage status */}
      <div className="card">
        <h2 className="card-title mb-1">حالة التخزين المحلي (IndexedDB)</h2>
        {storageInfo && (
          <div className="text-xs muted mb-2">
            المستخدم: {(storageInfo.usageBytes / 1024).toFixed(1)} كيلوبايت من أصل {(storageInfo.quotaBytes / (1024 * 1024)).toFixed(0)} ميجابايت ({storageInfo.percent}%)
          </div>
        )}
        <div className="row-between">
          <span className="text-xs fw-semi">حالة التخزين الدائم:</span>
          <span className={`badge ${persisted ? 'badge-green' : 'badge-amber'}`}>
            {persisted ? 'مفعّل' : 'غير مفعّل'}
          </span>
        </div>
        {offlineStatus && (
          <div className="mt-2" style={{ paddingTop: 10, borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="row-between">
              <span className="text-xs fw-semi">جاهزية العمل بدون إنترنت:</span>
              <span className={`badge ${offlineStatus.swActive ? 'badge-green' : 'badge-amber'}`}>
                {offlineStatus.swActive ? 'مفعّلة وجاهزة' : 'تعمل على استضافة HTTPS'}
              </span>
            </div>
            <div className="row-between">
              <span className="text-xs muted">الملفات المخزنة على الجهاز:</span>
              <span className="text-xs fw-bold num">{offlineStatus.cachedFiles} ملف</span>
            </div>
          </div>
        )}
        {!persisted && (
          <button type="button" className="btn btn-secondary btn-sm btn-block mt-2" onClick={handleRequestPersist}>
            طلب تفعيل التخزين الدائم من المتصفح
          </button>
        )}
      </div>

      <ConfirmDialog
        open={confirmRestore}
        title="تأكيد استعادة النسخة الاحتياطية"
        message="سيتم استبدال جميع البيانات الحالية بالبيانات الموجودة في ملف النسخة الاحتياطية المختار داخل معاملة واحدة آمنة. يُنصح بأخذ نسخة احتياطية من البيانات الحالية أولاً."
        confirmLabel="نعم، استبدل واستعد"
        danger
        onConfirm={handleRestoreConfirmed}
        onCancel={() => setConfirmRestore(false)}
      />
    </div>
  )
}

export function SettingsPage() {
  const { showToast } = useToast()
  const settings = useLiveQuery(() => db.settings.get('app'), [])

  const [storeName, setStoreName] = useState('')
  const [storePhone, setStorePhone] = useState('')
  const [storeAddress, setStoreAddress] = useState('')
  const [receiptFooter, setReceiptFooter] = useState('')
  const [enableTax, setEnableTax] = useState(false)
  const [defaultTaxRate, setDefaultTaxRate] = useState('0')
  const [expiryAlertDays, setExpiryAlertDays] = useState('60')
  const [backupReminderDays, setBackupReminderDays] = useState('7')
  const [allowNeg, setAllowNeg] = useState(true)
  const [loaded, setLoaded] = useState(false)

  // PIN states
  const [newPin, setNewPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')

  useEffect(() => {
    if (settings && !loaded) {
      setStoreName(settings.storeName)
      setStorePhone(settings.storePhone)
      setStoreAddress(settings.storeAddress)
      setReceiptFooter(settings.receiptFooter)
      setEnableTax(settings.enableTax)
      setDefaultTaxRate(String(settings.defaultTaxRate))
      setExpiryAlertDays(String(settings.expiryAlertDays))
      setBackupReminderDays(String(settings.backupReminderDays))
      setAllowNeg(settings.allowNegativeStockOverride)
      setLoaded(true)
    }
  }, [settings, loaded])

  const handleSaveSettings = async () => {
    await db.settings.update('app', {
      storeName: storeName.trim() || 'عالم الزراعة',
      storePhone: storePhone.trim(),
      storeAddress: storeAddress.trim(),
      receiptFooter: receiptFooter.trim(),
      enableTax,
      defaultTaxRate: Number(defaultTaxRate || 0),
      expiryAlertDays: Math.max(1, Number(expiryAlertDays || 60)),
      backupReminderDays: Math.max(1, Number(backupReminderDays || 7)),
      allowNegativeStockOverride: allowNeg,
    })
    showToast('تم حفظ الإعدادات بنجاح.', 'success')
  }

  const handleSetPin = async () => {
    if (!/^\d{4}$/.test(newPin)) {
      showToast('يجب أن يتكون رمز PIN من 4 أرقام بالضبط.', 'error')
      return
    }
    if (newPin !== confirmPin) {
      showToast('رمزا PIN غير متطابقين.', 'error')
      return
    }
    const salt = generateSalt()
    const hash = await hashPin(newPin, salt)
    await db.settings.update('app', { pinEnabled: true, pinSalt: salt, pinHash: hash })
    setNewPin('')
    setConfirmPin('')
    showToast('تم تفعيل قفل التطبيق برمز PIN بنجاح.', 'success')
  }

  const handleDisablePin = async () => {
    await db.settings.update('app', { pinEnabled: false, pinSalt: '', pinHash: '' })
    showToast('تم إيقاف قفل PIN.', 'info')
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="card">
        <h2 className="card-title mb-2">بيانات المحل وإعدادات الفاتورة</h2>
        <div className="form-group">
          <label className="form-label">اسم المحل</label>
          <input className="form-input" value={storeName} onChange={(e) => setStoreName(e.target.value)} />
        </div>
        <div className="form-row">
          <div className="form-group">
            <label className="form-label">رقم الهاتف</label>
            <input className="form-input" value={storePhone} onChange={(e) => setStorePhone(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label">أيام التنبيه قبل الانتهاء</label>
            <input type="number" className="form-input" min="1" value={expiryAlertDays} onChange={(e) => setExpiryAlertDays(e.target.value)} />
          </div>
        </div>
        <div className="form-group">
          <label className="form-label">العنوان</label>
          <input className="form-input" value={storeAddress} onChange={(e) => setStoreAddress(e.target.value)} />
        </div>
        <div className="form-group">
          <label className="form-label">تذييل الفاتورة المطبوعة</label>
          <input className="form-input" value={receiptFooter} onChange={(e) => setReceiptFooter(e.target.value)} />
        </div>
        <div className="form-group">
          <label className="form-label">التذكير بالنسخ الاحتياطي كل (يوم)</label>
          <input type="number" className="form-input" min="1" value={backupReminderDays} onChange={(e) => setBackupReminderDays(e.target.value)} />
        </div>
        <div className="row-between mb-2">
          <label className="form-label" style={{ margin: 0 }}>تفعيل الضريبة (قابلة للتهيئة)</label>
          <input type="checkbox" checked={enableTax} onChange={(e) => setEnableTax(e.target.checked)} style={{ width: 20, height: 20 }} />
        </div>
        {enableTax && (
          <div className="form-group">
            <label className="form-label">نسبة الضريبة (%)</label>
            <input type="number" step="0.01" min="0" className="form-input" value={defaultTaxRate} onChange={(e) => setDefaultTaxRate(e.target.value)} />
          </div>
        )}
        <div className="row-between mb-2">
          <label className="form-label" style={{ margin: 0 }}>السماح بالبيع بالسالب بإذن إداري</label>
          <input type="checkbox" checked={allowNeg} onChange={(e) => setAllowNeg(e.target.checked)} style={{ width: 20, height: 20 }} />
        </div>
        <button type="button" className="btn btn-primary btn-block" onClick={handleSaveSettings}>
          حفظ الإعدادات
        </button>
      </div>

      {/* PIN Security */}
      <div className="card">
        <h2 className="card-title mb-1"><Lock size={17} color="var(--brand-700)" /> حماية الوصول برمز PIN</h2>
        <div className="alert-box alert-warning text-xs mb-2">
          تنويه شفاف: رمز PIN يعمل كقفل لمنع فتح التطبيق من غير المصرح لهم، ولا يُعد تشفيراً كاملاً للبيانات المخزنة في قاعدة IndexedDB على الجهاز.
        </div>
        {settings?.pinEnabled ? (
          <div className="row-between">
            <span className="badge badge-green">قفل PIN مفعّل</span>
            <button type="button" className="btn btn-danger-outline btn-sm" onClick={handleDisablePin}>إيقاف قفل PIN</button>
          </div>
        ) : (
          <>
            <div className="form-row">
              <div className="form-group">
                <label className="form-label">رمز جديد (4 أرقام)</label>
                <input type="password" inputMode="numeric" maxLength={4} className="form-input" value={newPin} onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))} />
              </div>
              <div className="form-group">
                <label className="form-label">تأكيد الرمز</label>
                <input type="password" inputMode="numeric" maxLength={4} className="form-input" value={confirmPin} onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ''))} />
              </div>
            </div>
            <button type="button" className="btn btn-primary btn-block" onClick={handleSetPin}>
              تفعيل قفل PIN
            </button>
          </>
        )}
      </div>
    </div>
  )
}
