import Dexie, { type Table } from 'dexie'
import type {
  AppSettings,
  AuditLog,
  Batch,
  CashTransaction,
  Category,
  Counter,
  Customer,
  Expense,
  ExpenseCategory,
  PartyTransaction,
  Product,
  ProductUnit,
  PurchaseInvoice,
  PurchaseInvoiceItem,
  ReturnDocument,
  SalesInvoice,
  SalesInvoiceItem,
  StockCount,
  StockMovement,
  Supplier,
} from '../types/models'
import { generateId } from '../utils/math'

export const DB_SCHEMA_VERSION = 1

export class AlamAlZiraaDB extends Dexie {
  settings!: Table<AppSettings, 'app'>
  categories!: Table<Category, string>
  products!: Table<Product, string>
  productUnits!: Table<ProductUnit, string>
  batches!: Table<Batch, string>
  stockMovements!: Table<StockMovement, string>
  stockCounts!: Table<StockCount, string>
  customers!: Table<Customer, string>
  suppliers!: Table<Supplier, string>
  salesInvoices!: Table<SalesInvoice, string>
  salesInvoiceItems!: Table<SalesInvoiceItem, string>
  purchaseInvoices!: Table<PurchaseInvoice, string>
  purchaseInvoiceItems!: Table<PurchaseInvoiceItem, string>
  returns!: Table<ReturnDocument, string>
  cashTransactions!: Table<CashTransaction, string>
  partyTransactions!: Table<PartyTransaction, string>
  expenseCategories!: Table<ExpenseCategory, string>
  expenses!: Table<Expense, string>
  auditLogs!: Table<AuditLog, string>
  counters!: Table<Counter, string>

  constructor(name = 'AlamAlZiraaDB') {
    super(name)
    this.version(DB_SCHEMA_VERSION).stores({
      settings: 'id',
      categories: 'id, name',
      products: 'id, &code, barcode, name, categoryId, productType, isActive',
      productUnits: 'id, productId, barcode, [productId+unitName]',
      batches: 'id, productId, batchNumber, expiryDate, purchaseInvoiceId, [productId+expiryDate]',
      stockMovements: 'id, productId, batchId, movementType, referenceId, referenceNumber, date, createdAt',
      stockCounts: 'id, &countNumber, date, createdAt',
      customers: 'id, name, phone, isActive',
      suppliers: 'id, name, phone, isActive',
      salesInvoices: 'id, &invoiceNumber, &idempotencyKey, date, customerId, status, paymentStatus, createdAt',
      salesInvoiceItems: 'id, invoiceId, productId',
      purchaseInvoices: 'id, &invoiceNumber, &idempotencyKey, date, supplierId, status, paymentStatus, createdAt',
      purchaseInvoiceItems: 'id, invoiceId, productId, batchId',
      returns: 'id, &returnNumber, &idempotencyKey, kind, originalInvoiceId, partyId, date, createdAt',
      cashTransactions: 'id, &transactionNumber, date, type, direction, referenceId, partyId, createdAt',
      partyTransactions: 'id, partyType, partyId, [partyType+partyId], date, referenceId, createdAt',
      expenseCategories: 'id, name',
      expenses: 'id, &expenseNumber, categoryId, date, status, createdAt',
      auditLogs: 'id, timestamp, action, entityType, entityId',
      counters: 'id',
    })
  }
}

export const db = new AlamAlZiraaDB()

const DEFAULT_CATEGORIES = [
  'مبيدات حشرية',
  'مبيدات فطرية',
  'مبيدات حشائش',
  'أسمدة ومغذيات',
  'مخصبات ومنشطات نمو',
  'بذور وتقاوي',
  'مستلزمات ري ومكافحة',
]

const DEFAULT_EXPENSE_CATEGORIES = [
  'الكهرباء والمياه',
  'الإيجار',
  'النقل والمشال',
  'المرتبات والأجور',
  'صيانة وتشغيل',
  'اتصالات وإنترنت',
  'ضرائب ورسوم',
  'مصروفات أخرى',
]

export function getDefaultSettings(): AppSettings {
  return {
    id: 'app',
    storeName: 'عالم الزراعة',
    storePhone: '',
    storeAddress: '',
    taxNumber: '',
    enableTax: false,
    defaultTaxRate: 0,
    currency: 'EGP',
    lowStockDefault: 5,
    expiryAlertDays: 60,
    pinEnabled: false,
    pinHash: '',
    pinSalt: '',
    theme: 'light',
    lastBackupAt: null,
    backupReminderDays: 7,
    receiptFooter: 'شكراً لتعاملكم معنا - عالم الزراعة',
    allowNegativeStockOverride: true,
    initializedAt: new Date().toISOString(),
  }
}

let initPromise: Promise<void> | null = null

/**
 * Initializes essential configuration and empty classification lists only.
 * NO demo products, customers, suppliers, or fake invoices are ever seeded.
 */
export async function ensureDatabaseInitialized(targetDb: AlamAlZiraaDB = db): Promise<void> {
  if (targetDb === db && initPromise) {
    return initPromise
  }

  const run = async () => {
    await targetDb.transaction('rw', [targetDb.settings, targetDb.categories, targetDb.expenseCategories], async () => {
      const existingSettings = await targetDb.settings.get('app')
      if (!existingSettings) {
        await targetDb.settings.add(getDefaultSettings())
      }

      const catCount = await targetDb.categories.count()
      if (catCount === 0) {
        const now = new Date().toISOString()
        await targetDb.categories.bulkAdd(
          DEFAULT_CATEGORIES.map((name) => ({
            id: generateId(),
            name,
            description: '',
            createdAt: now,
          }))
        )
      }

      const expCatCount = await targetDb.expenseCategories.count()
      if (expCatCount === 0) {
        const now = new Date().toISOString()
        await targetDb.expenseCategories.bulkAdd(
          DEFAULT_EXPENSE_CATEGORIES.map((name) => ({
            id: generateId(),
            name,
            createdAt: now,
          }))
        )
      }
    })
  }

  if (targetDb === db) {
    initPromise = run().catch((err) => {
      initPromise = null
      throw err
    })
    return initPromise
  }
  return run()
}

export async function requestPersistentStorage(): Promise<{ persisted: boolean; supported: boolean }> {
  if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
    try {
      const persisted = await navigator.storage.persist()
      return { persisted, supported: true }
    } catch {
      return { persisted: false, supported: true }
    }
  }
  return { persisted: false, supported: false }
}

export async function getStorageEstimate(): Promise<{ usageBytes: number; quotaBytes: number; percent: number } | null> {
  if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
    try {
      const est = await navigator.storage.estimate()
      const usageBytes = est.usage ?? 0
      const quotaBytes = est.quota ?? 0
      const percent = quotaBytes > 0 ? Math.min(100, Math.round((usageBytes / quotaBytes) * 1000) / 10) : 0
      return { usageBytes, quotaBytes, percent }
    } catch {
      return null
    }
  }
  return null
}

export function formatStorageError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'QuotaExceededError') {
      return 'مساحة التخزين على الجهاز ممتلئة. يُرجى أخذ نسخة احتياطية وتفريغ مساحة على الهاتف ثم إعادة المحاولة.'
    }
    return err.message
  }
  return 'حدث خطأ غير متوقع في قاعدة البيانات.'
}
