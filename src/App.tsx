import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  ArrowRight,
  Home,
  Lock,
  Menu,
  Moon,
  Package,
  ShoppingCart,
  Sun,
  Wallet,
  WifiOff,
} from 'lucide-react'
import { PinLockScreen, ToastProvider } from './components/UI'
import { db, ensureDatabaseInitialized, requestPersistentStorage } from './db/database'
import { AccountsPage } from './pages/AccountsPage'
import { BackupPage, SettingsPage } from './pages/BackupSettingsPage'
import { DashboardPage, type NavTarget } from './pages/DashboardPage'
import { InventoryPage } from './pages/InventoryPage'
import { MorePage } from './pages/MorePage'
import { PartiesPage } from './pages/PartiesPage'
import { PurchasesPage } from './pages/PurchasesPage'
import { ReportsPage } from './pages/ReportsPage'
import { SalesPage } from './pages/SalesPage'

const PAGE_TITLES: Record<NavTarget, string> = {
  dashboard: 'عالم الزراعة',
  sales: 'المبيعات',
  inventory: 'المخزون والأصناف',
  accounts: 'الخزنة والحسابات',
  more: 'المزيد',
  purchases: 'المشتريات',
  customers: 'إدارة العملاء',
  suppliers: 'إدارة الموردين',
  reports: 'التقارير والتحليلات',
  backup: 'النسخ الاحتياطي',
  settings: 'الإعدادات',
}

const SUB_PAGES: NavTarget[] = ['purchases', 'customers', 'suppliers', 'reports', 'backup', 'settings']

export default function App() {
  const [ready, setReady] = useState(false)
  const [initError, setInitError] = useState('')
  const [unlocked, setUnlocked] = useState(false)
  const [route, setRoute] = useState<NavTarget>('dashboard')
  const [subTab, setSubTab] = useState<string | undefined>(undefined)
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true)

  const settings = useLiveQuery(() => (ready ? db.settings.get('app') : undefined), [ready])

  useEffect(() => {
    ensureDatabaseInitialized(db)
      .then(() => {
        setReady(true)
        requestPersistentStorage().catch(() => {})
      })
      .catch((err) => {
        setInitError((err as Error)?.message || 'تعذر فتح قاعدة البيانات المحلية IndexedDB.')
      })
  }, [])

  useEffect(() => {
    const onOnline = () => setIsOnline(true)
    const onOffline = () => setIsOnline(false)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [])

  useEffect(() => {
    if (settings?.theme) {
      document.documentElement.setAttribute('data-theme', settings.theme)
    }
  }, [settings?.theme])

  const handleNavigate = (target: NavTarget, tab?: string) => {
    setRoute(target)
    setSubTab(tab)
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })
  }

  const toggleTheme = async () => {
    if (!settings) return
    await db.settings.update('app', { theme: settings.theme === 'dark' ? 'light' : 'dark' })
  }

  if (initError) {
    return (
      <div style={{ padding: 24, textAlign: 'center', fontFamily: 'var(--font-sans)' }}>
        <h2>تعذر تشغيل قاعدة البيانات المحلية</h2>
        <p>{initError}</p>
      </div>
    )
  }

  if (!ready || !settings) {
    return (
      <div className="pin-screen">
        <img src="./pwa-192x192.png" alt="عالم الزراعة" style={{ width: 92, height: 92, borderRadius: 22, marginBottom: 14, border: '2px solid #dab65d', background: '#ffffff', padding: 6, objectFit: 'contain' }} />
        <h1 style={{ margin: 0, fontSize: '1.25rem' }}>نظام إدارة عالم الزراعة</h1>
        <p style={{ color: 'rgba(255,255,255,0.75)', fontSize: '0.84rem' }}>جارٍ تجهيز قاعدة البيانات المحلية...</p>
      </div>
    )
  }

  if (settings.pinEnabled && settings.pinHash && !unlocked) {
    return (
      <PinLockScreen
        storeName={settings.storeName}
        pinHash={settings.pinHash}
        pinSalt={settings.pinSalt}
        onUnlock={() => setUnlocked(true)}
      />
    )
  }

  const isSubPage = SUB_PAGES.includes(route)
  const navActive: NavTarget = isSubPage ? 'more' : route

  return (
    <ToastProvider>
      <div className="app-shell">
        {/* Top App Bar */}
        <header className="top-bar no-print">
          <div className="top-bar-title-wrap">
            {isSubPage ? (
              <button
                type="button"
                className="icon-btn-header"
                onClick={() => handleNavigate('more')}
                aria-label="رجوع"
              >
                <ArrowRight size={20} />
              </button>
            ) : (
              <img src="./pwa-192x192.png" alt="شعار عالم الزراعة" className="top-bar-logo" />
            )}
            <div style={{ minWidth: 0 }}>
              <h1 className="top-bar-title">
                {route === 'dashboard' ? settings.storeName : PAGE_TITLES[route]}
              </h1>
              <div className="top-bar-subtitle">
                {!isOnline ? (
                  <>
                    <WifiOff size={12} /> يعمل بدون إنترنت (محلي بالكامل)
                  </>
                ) : (
                  'نظام إدارة المبيعات والمخازن • ج.م'
                )}
              </div>
            </div>
          </div>
          <div className="top-bar-actions">
            {settings.pinEnabled && (
              <button
                type="button"
                className="icon-btn-header"
                onClick={() => setUnlocked(false)}
                aria-label="قفل التطبيق"
                title="قفل التطبيق"
              >
                <Lock size={17} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn-header"
              onClick={toggleTheme}
              aria-label="تبديل المظهر"
              title="الوضع الليلي / النهاري"
            >
              {settings.theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </button>
          </div>
        </header>

        {/* Main Screen Content */}
        <main className="app-main">
          {route === 'dashboard' && <DashboardPage onNavigate={handleNavigate} />}
          {route === 'sales' && <SalesPage key={subTab ?? 'sales'} initialTab={subTab} />}
          {route === 'inventory' && <InventoryPage key={subTab ?? 'inv'} initialTab={subTab} />}
          {route === 'accounts' && <AccountsPage key={subTab ?? 'acc'} initialTab={subTab} />}
          {route === 'more' && <MorePage onNavigate={handleNavigate} />}
          {route === 'purchases' && <PurchasesPage key={subTab ?? 'pur'} initialTab={subTab} />}
          {route === 'customers' && <PartiesPage kind="customer" />}
          {route === 'suppliers' && <PartiesPage kind="supplier" />}
          {route === 'reports' && <ReportsPage />}
          {route === 'backup' && <BackupPage />}
          {route === 'settings' && <SettingsPage />}
        </main>

        {/* Bottom Mobile Navigation */}
        <nav className="bottom-nav no-print" aria-label="التنقل الرئيسي">
          <button type="button" className={`nav-item ${navActive === 'dashboard' ? 'active' : ''}`} onClick={() => handleNavigate('dashboard')}>
            <span className="nav-icon-pill"><Home size={20} /></span>
            <span>الرئيسية</span>
          </button>
          <button type="button" className={`nav-item ${navActive === 'sales' ? 'active' : ''}`} onClick={() => handleNavigate('sales', 'new')}>
            <span className="nav-icon-pill"><ShoppingCart size={20} /></span>
            <span>المبيعات</span>
          </button>
          <button type="button" className={`nav-item ${navActive === 'inventory' ? 'active' : ''}`} onClick={() => handleNavigate('inventory', 'products')}>
            <span className="nav-icon-pill"><Package size={20} /></span>
            <span>المخزون</span>
          </button>
          <button type="button" className={`nav-item ${navActive === 'accounts' ? 'active' : ''}`} onClick={() => handleNavigate('accounts', 'cash')}>
            <span className="nav-icon-pill"><Wallet size={20} /></span>
            <span>الحسابات</span>
          </button>
          <button type="button" className={`nav-item ${navActive === 'more' ? 'active' : ''}`} onClick={() => handleNavigate('more')}>
            <span className="nav-icon-pill"><Menu size={20} /></span>
            <span>المزيد</span>
          </button>
        </nav>
      </div>
    </ToastProvider>
  )
}
