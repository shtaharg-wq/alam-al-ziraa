import { useLiveQuery } from 'dexie-react-hooks'
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  BarChart3,
  Clock,
  Package,
  Plus,
  Receipt,
  ShieldAlert,
  ShoppingBag,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react'
import { db } from '../db/database'
import { getDashboardMetrics } from '../services/reportsService'
import { daysSince, formatDateAr } from '../utils/dates'
import { formatMoney, formatQty } from '../utils/math'

export type NavTarget =
  | 'dashboard'
  | 'sales'
  | 'inventory'
  | 'accounts'
  | 'more'
  | 'purchases'
  | 'customers'
  | 'suppliers'
  | 'reports'
  | 'backup'
  | 'settings'

export function DashboardPage({ onNavigate }: { onNavigate: (target: NavTarget, sub?: string) => void }) {
  const settings = useLiveQuery(() => db.settings.get('app'), [])
  const metrics = useLiveQuery(
    async () => {
      return getDashboardMetrics(db)
    },
    []
  )

  if (!metrics) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: 28 }}>
        <div className="muted fw-bold">جارٍ تحميل البيانات من قاعدة البيانات المحلية...</div>
      </div>
    )
  }

  const backupDays = settings?.lastBackupAt ? daysSince(settings.lastBackupAt) : null
  const reminderLimit = settings?.backupReminderDays ?? 7
  const needsBackupReminder =
    metrics.productCount > 0 && (backupDays === null || backupDays >= reminderLimit)

  const maxTrend = Math.max(1, ...metrics.salesTrend7Days.map((d) => d.sales))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Backup reminder banner */}
      {needsBackupReminder && (
        <div className="alert-box alert-warning" style={{ cursor: 'pointer' }} onClick={() => onNavigate('backup')}>
          <ShieldAlert size={18} style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1 }}>
            <div className="fw-bold">تذكير النسخ الاحتياطي</div>
            <div className="text-xs">
              {backupDays === null
                ? 'لم يتم أخذ نسخة احتياطية حتى الآن. اضغط هنا لحفظ نسخة احتياطية لبياناتك.'
                : `مضى ${backupDays} يوم على آخر نسخة احتياطية. يُنصح بحفظ نسخة جديدة الآن.`}
            </div>
          </div>
        </div>
      )}

      {/* Hero summary: Cash Balance & Month Sales/Profit (distinguished clearly!) */}
      <div className="hero-card">
        <div className="row-between mb-1">
          <span style={{ fontSize: '0.8rem', color: 'rgba(255,255,255,0.82)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Wallet size={16} color="#dab65d" />
            رصيد الخزنة الفعلي (السيولة)
          </span>
          <span className="badge" style={{ background: 'rgba(218,182,93,0.2)', color: '#f3dc97', border: '1px solid rgba(218,182,93,0.4)' }}>
            {formatDateAr(new Date().toISOString())}
          </span>
        </div>
        <div className="num" style={{ fontSize: '1.85rem', fontWeight: 800, color: '#fff', lineHeight: 1.2, textAlign: 'right' }}>
          {formatMoney(metrics.cashBalance)}
        </div>
        <div className="kpi-grid-2 mt-2" style={{ paddingTop: 10, borderTop: '1px solid rgba(255,255,255,0.16)' }}>
          <div>
            <div style={{ fontSize: '0.72rem', color: 'rgba(255,255,255,0.72)' }}>مبيعات اليوم</div>
            <div className="num" style={{ fontSize: '1.02rem', fontWeight: 800, color: '#fff', textAlign: 'right' }}>
              {formatMoney(metrics.todaySales)}
            </div>
          </div>
          <div>
            <div style={{ fontSize: '0.72rem', color: 'rgba(255,255,255,0.72)' }}>صافي ربح الشهر (محاسبي)</div>
            <div className="num" style={{ fontSize: '1.02rem', fontWeight: 800, color: '#f3dc97', textAlign: 'right' }}>
              {formatMoney(metrics.netProfitMonth)}
            </div>
          </div>
        </div>
      </div>

      {/* Quick Actions */}
      <div className="quick-grid">
        <button type="button" className="quick-btn" onClick={() => onNavigate('sales', 'new')}>
          <span className="quick-btn-icon"><Plus size={20} /></span>
          فاتورة بيع
        </button>
        <button type="button" className="quick-btn" onClick={() => onNavigate('purchases', 'new')}>
          <span className="quick-btn-icon gold"><ShoppingBag size={19} /></span>
          فاتورة شراء
        </button>
        <button type="button" className="quick-btn" onClick={() => onNavigate('accounts', 'expense')}>
          <span className="quick-btn-icon"><Receipt size={19} /></span>
          مصروف
        </button>
        <button type="button" className="quick-btn" onClick={() => onNavigate('customers')}>
          <span className="quick-btn-icon"><Users size={19} /></span>
          تحصيل عميل
        </button>
      </div>

      {/* Real KPI Grid */}
      <div className="kpi-grid-2">
        <div className="kpi-card" onClick={() => onNavigate('reports')} style={{ cursor: 'pointer' }}>
          <span className="kpi-label"><TrendingUp size={14} /> مبيعات الشهر</span>
          <span className="kpi-value num">{formatMoney(metrics.monthSales)}</span>
        </div>
        <div className="kpi-card" onClick={() => onNavigate('purchases')} style={{ cursor: 'pointer' }}>
          <span className="kpi-label"><ShoppingBag size={14} /> مشتريات اليوم</span>
          <span className="kpi-value num">{formatMoney(metrics.todayPurchases)}</span>
        </div>
        <div className="kpi-card" onClick={() => onNavigate('accounts')} style={{ cursor: 'pointer' }}>
          <span className="kpi-label"><ArrowUpRight size={14} /> إجمالي المصروفات (الشهر)</span>
          <span className="kpi-value danger num">{formatMoney(metrics.totalExpensesMonth)}</span>
        </div>
        <div className="kpi-card" onClick={() => onNavigate('reports')} style={{ cursor: 'pointer' }}>
          <span className="kpi-label"><BarChart3 size={14} /> صافي الربح التراكمي</span>
          <span className={`kpi-value num ${metrics.netProfitTotal >= 0 ? 'positive' : 'danger'}`}>
            {formatMoney(metrics.netProfitTotal)}
          </span>
        </div>
        <div className="kpi-card" onClick={() => onNavigate('customers')} style={{ cursor: 'pointer' }}>
          <span className="kpi-label"><ArrowDownLeft size={14} /> ديون لدى العملاء</span>
          <span className="kpi-value gold num">{formatMoney(metrics.customerDebtTotal)}</span>
        </div>
        <div className="kpi-card" onClick={() => onNavigate('suppliers')} style={{ cursor: 'pointer' }}>
          <span className="kpi-label"><ArrowUpRight size={14} /> مستحقات للموردين</span>
          <span className="kpi-value danger num">{formatMoney(metrics.supplierPayableTotal)}</span>
        </div>
        <div className="kpi-card" onClick={() => onNavigate('inventory')} style={{ cursor: 'pointer' }}>
          <span className="kpi-label"><Package size={14} /> قيمة المخزون بالتكلفة</span>
          <span className="kpi-value num">{formatMoney(metrics.inventoryValueAtCost)}</span>
        </div>
        <div className="kpi-card" onClick={() => onNavigate('inventory')} style={{ cursor: 'pointer' }}>
          <span className="kpi-label"><Package size={14} /> عدد الأصناف النشطة</span>
          <span className="kpi-value num">{formatQty(metrics.productCount)}</span>
        </div>
      </div>

      {/* 7-day trend bar chart */}
      <div className="card">
        <div className="card-header">
          <h2 className="card-title"><BarChart3 size={17} color="var(--brand-700)" /> مبيعات آخر 7 أيام</h2>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('reports')}>
            كل التقارير
          </button>
        </div>
        <div className="mini-bars">
          {metrics.salesTrend7Days.map((day) => {
            const pct = Math.max(5, Math.round((day.sales / maxTrend) * 100))
            return (
              <div key={day.date} className="mini-bar-col" title={`${day.label}: ${formatMoney(day.sales)}`}>
                <div
                  className="mini-bar-fill"
                  style={{
                    height: `${day.sales > 0 ? pct : 4}%`,
                    opacity: day.sales > 0 ? 1 : 0.25,
                  }}
                />
                <span className="text-xs muted num">{day.label}</span>
              </div>
            )
          })}
        </div>
      </div>

      {/* Alerts: Low stock & Expiring batches */}
      {(metrics.lowStockProducts.length > 0 || metrics.expiringBatches.length > 0) && (
        <div className="card">
          <div className="card-header">
            <h2 className="card-title"><AlertTriangle size={17} color="var(--warning-600)" /> تنبيهات المخزون والصلاحية</h2>
          </div>

          {metrics.expiringBatches.length > 0 && (
            <div className="mb-2">
              <div className="text-xs fw-bold muted mb-1" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <Clock size={13} /> أصناف قريبة من انتهاء الصلاحية ({metrics.expiringBatches.length})
              </div>
              <div className="list-stack">
                {metrics.expiringBatches.slice(0, 4).map((b) => (
                  <div key={b.batchId} className="list-item clickable" onClick={() => onNavigate('inventory', 'batches')}>
                    <div>
                      <div className="fw-bold text-sm">{b.productName}</div>
                      <div className="text-xs muted">
                        تشغيلة: {b.batchNumber} • الرصيد: {formatQty(b.remainingQty)} {b.baseUnit}
                      </div>
                    </div>
                    <span className={`badge ${b.daysLeft <= 0 ? 'badge-red' : b.daysLeft <= 30 ? 'badge-amber' : 'badge-gold'}`}>
                      {b.daysLeft <= 0 ? 'منتهي الصلاحية' : `متبقي ${b.daysLeft} يوم`}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {metrics.lowStockProducts.length > 0 && (
            <div>
              <div className="text-xs fw-bold muted mb-1">
                أصناف أوشكت على النفاد ({metrics.lowStockProducts.length})
              </div>
              <div className="list-stack">
                {metrics.lowStockProducts.slice(0, 4).map(({ product, stockQty }) => (
                  <div key={product.id} className="list-item clickable" onClick={() => onNavigate('inventory', 'products')}>
                    <div>
                      <div className="fw-bold text-sm">{product.name}</div>
                      <div className="text-xs muted">حد التنبيه: {formatQty(product.lowStockThreshold)} {product.baseUnit}</div>
                    </div>
                    <span className={`badge ${stockQty <= 0 ? 'badge-red' : 'badge-amber'}`}>
                      {stockQty <= 0 ? 'نفد' : `${formatQty(stockQty)} ${product.baseUnit}`}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Recent Operations */}
      <div className="card">
        <div className="card-header">
          <h2 className="card-title"><Receipt size={17} color="var(--brand-700)" /> آخر الفواتير والعمليات</h2>
        </div>
        {metrics.recentOperations.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '14px 8px' }} className="muted text-sm">
            لا توجد عمليات مسجلة بعد. ابدأ بإضافة أصنافك ثم تسجيل أول فاتورة شراء أو بيع.
          </div>
        ) : (
          <div className="list-stack">
            {metrics.recentOperations.map((op) => (
              <div key={`${op.kind}-${op.id}`} className="list-item">
                <div style={{ minWidth: 0 }}>
                  <div className="fw-bold text-sm" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {op.title}
                  </div>
                  <div className="text-xs muted">
                    {op.ref} • {formatDateAr(op.date)}
                    {op.status === 'cancelled' && <span className="badge badge-red" style={{ marginRight: 6 }}>ملغية</span>}
                  </div>
                </div>
                <div className={`fw-bold text-sm num ${op.kind === 'expense' ? 'danger' : ''}`}>
                  {formatMoney(op.amount)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* First-time guide when DB is clean */}
      {metrics.productCount === 0 && (
        <div className="alert-box alert-info">
          <div>
            <div className="fw-bold mb-1">مرحباً بك في نظام إدارة عالم الزراعة</div>
            <div className="text-xs" style={{ lineHeight: 1.7 }}>
              قاعدة البيانات نظيفة وجاهزة للاستخدام التجاري الفعلي بدون أي بيانات تجريبية. للبدء:
              <br />1. أضف أصناف المحل (المبيدات، الأسمدة، المخصبات) من قسم المخزون.
              <br />2. سجّل رصيد الخزنة الافتتاحي من قسم الحسابات.
              <br />3. أضف الموردين والعملاء ثم ابدأ تسجيل المشتريات والمبيعات.
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
