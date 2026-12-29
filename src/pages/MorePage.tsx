import {
  BarChart3,
  CheckCircle2,
  ChevronLeft,
  Database,
  Download,
  Settings,
  ShoppingBag,
  Truck,
  Users,
} from 'lucide-react'
import { useToast } from '../components/UI'
import { useInstallPrompt } from '../hooks/useInstallPrompt'
import type { NavTarget } from './DashboardPage'

export function MorePage({ onNavigate }: { onNavigate: (target: NavTarget) => void }) {
  const { showToast } = useToast()
  const { canInstall, isInstalled, promptInstall } = useInstallPrompt()

  const items: Array<{ key: NavTarget; title: string; subtitle: string; icon: React.ReactNode }> = [
    { key: 'purchases', title: 'المشتريات وفواتير الموردين', subtitle: 'إدخال البضاعة والتشغيلات والمرتجعات', icon: <ShoppingBag size={20} /> },
    { key: 'customers', title: 'إدارة العملاء', subtitle: 'الحسابات والديون وكشوف الحساب والتحصيل', icon: <Users size={20} /> },
    { key: 'suppliers', title: 'إدارة الموردين', subtitle: 'المستحقات والسداد وكشوف الحساب', icon: <Truck size={20} /> },
    { key: 'reports', title: 'التقارير والتحليلات', subtitle: '14 تقريراً مالياً ومخزنياً مع تصدير Excel/PDF', icon: <BarChart3 size={20} /> },
    { key: 'backup', title: 'النسخ الاحتياطي وسلامة البيانات', subtitle: 'تصدير واستعادة JSON وفحص المطابقة', icon: <Database size={20} /> },
    { key: 'settings', title: 'الإعدادات والحماية (PIN)', subtitle: 'بيانات المحل والضرائب والتنبيهات والقفل', icon: <Settings size={20} /> },
  ]

  const handleInstall = async () => {
    const res = await promptInstall()
    if (res === 'accepted') {
      showToast('تم تثبيت التطبيق على شاشة الهاتف بنجاح.', 'success')
    }
  }

  return (
    <div className="list-stack">
      {canInstall && (
        <div className="hero-card" style={{ padding: 14 }}>
          <div className="fw-bold text-sm mb-1" style={{ color: '#f3dc97' }}>
            تثبيت التطبيق على شاشة الهاتف
          </div>
          <div className="text-xs mb-2" style={{ color: 'rgba(255,255,255,0.86)' }}>
            ثبّت «عالم الزراعة» على موبايلك ليفتح كبرنامج كامل ويعمل بدون إنترنت في أي وقت.
          </div>
          <button type="button" className="btn btn-gold btn-block" onClick={handleInstall}>
            <Download size={18} /> تثبيت الآن
          </button>
        </div>
      )}

      {isInstalled && (
        <div className="alert-box alert-success text-xs">
          <CheckCircle2 size={16} /> التطبيق مثبّت ويعمل كبرنامج مستقل على هذا الجهاز.
        </div>
      )}

      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          className="list-item clickable"
          style={{ width: '100%', textAlign: 'right', fontFamily: 'var(--font-sans)', cursor: 'pointer' }}
          onClick={() => onNavigate(item.key)}
        >
          <div className="row-center" style={{ gap: 12 }}>
            <div
              style={{
                width: 42,
                height: 42,
                borderRadius: 12,
                background: 'var(--brand-100)',
                color: 'var(--brand-800)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              {item.icon}
            </div>
            <div>
              <div className="fw-bold text-sm" style={{ color: 'var(--text)' }}>{item.title}</div>
              <div className="text-xs muted">{item.subtitle}</div>
            </div>
          </div>
          <ChevronLeft size={18} color="var(--text-muted)" />
        </button>
      ))}
    </div>
  )
}
