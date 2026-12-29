export type ProductType =
  | 'insecticide'
  | 'fungicide'
  | 'herbicide'
  | 'fertilizer'
  | 'conditioner'
  | 'seeds'
  | 'supplies'

export const PRODUCT_TYPE_LABELS: Record<ProductType, string> = {
  insecticide: 'مبيد حشري',
  fungicide: 'مبيد فطري',
  herbicide: 'مبيد حشائش',
  fertilizer: 'سماد',
  conditioner: 'مخصب',
  seeds: 'بذور',
  supplies: 'مستلزمات زراعية',
}

export type PaymentMethod = 'cash' | 'vodafone_cash' | 'instapay' | 'bank_transfer' | 'credit' | 'mixed'

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'نقدي (كاش)',
  vodafone_cash: 'فودافون كاش',
  instapay: 'إنستاباي',
  bank_transfer: 'تحويل بنكي',
  credit: 'آجل',
  mixed: 'دفع جزئي / مختلط',
}

export type PaidChannel = 'cash' | 'vodafone_cash' | 'instapay' | 'bank_transfer'

export const PAID_CHANNEL_LABELS: Record<PaidChannel, string> = {
  cash: 'نقدي (كاش)',
  vodafone_cash: 'فودافون كاش',
  instapay: 'إنستاباي',
  bank_transfer: 'تحويل بنكي',
}

export type PaymentStatus = 'paid' | 'partial' | 'credit'
export type InvoiceStatus = 'posted' | 'cancelled' | 'partial_return' | 'returned'

export type MovementType =
  | 'opening'
  | 'purchase'
  | 'purchase_return'
  | 'purchase_cancel'
  | 'sale'
  | 'sale_return'
  | 'sale_cancel'
  | 'adjustment_in'
  | 'adjustment_out'

export const MOVEMENT_TYPE_LABELS: Record<MovementType, string> = {
  opening: 'رصيد افتتاحي',
  purchase: 'فاتورة شراء',
  purchase_return: 'مرتجع شراء',
  purchase_cancel: 'إلغاء شراء',
  sale: 'فاتورة بيع',
  sale_return: 'مرتجع بيع',
  sale_cancel: 'إلغاء بيع',
  adjustment_in: 'تسوية زيادة (جرد)',
  adjustment_out: 'تسوية عجز (جرد)',
}

export type CashTransactionType =
  | 'opening_balance'
  | 'sale_receipt'
  | 'customer_collection'
  | 'other_income'
  | 'capital_addition'
  | 'purchase_return_receipt'
  | 'sale_cancel_refund'
  | 'purchase_payment'
  | 'supplier_payment'
  | 'expense'
  | 'owner_withdrawal'
  | 'sale_return_refund'
  | 'purchase_cancel_receipt'

export const CASH_TX_TYPE_LABELS: Record<CashTransactionType, string> = {
  opening_balance: 'رصيد خزنة افتتاحي',
  sale_receipt: 'تحصيل فاتورة بيع',
  customer_collection: 'تحصيل من عميل',
  other_income: 'إيرادات أخرى',
  capital_addition: 'إضافة رأس مال',
  purchase_return_receipt: 'استرداد مرتجع شراء',
  sale_cancel_refund: 'رد مبلغ إلغاء بيع',
  purchase_payment: 'سداد فاتورة شراء',
  supplier_payment: 'سداد لمورد',
  expense: 'مصروف',
  owner_withdrawal: 'مسحوبات المالك',
  sale_return_refund: 'رد مبلغ مرتجع بيع',
  purchase_cancel_receipt: 'استرداد إلغاء شراء',
}

export interface AppSettings {
  id: 'app'
  storeName: string
  storePhone: string
  storeAddress: string
  taxNumber: string
  enableTax: boolean
  defaultTaxRate: number
  currency: 'EGP'
  lowStockDefault: number
  expiryAlertDays: number
  pinEnabled: boolean
  pinHash: string
  pinSalt: string
  theme: 'light' | 'dark'
  lastBackupAt: string | null
  backupReminderDays: number
  receiptFooter: string
  allowNegativeStockOverride: boolean
  initializedAt: string
}

export interface Category {
  id: string
  name: string
  description: string
  createdAt: string
}

export interface Product {
  id: string
  code: string
  barcode: string
  name: string
  categoryId: string
  manufacturer: string
  activeIngredient: string
  concentration: string
  productType: ProductType
  baseUnit: string
  packageSize: string
  purchasePrice: number
  salePrice: number
  lowStockThreshold: number
  notes: string
  imageDataUrl: string
  isActive: boolean
  createdAt: string
  updatedAt: string
}

export interface ProductUnit {
  id: string
  productId: string
  unitName: string
  /** Number of base units in 1 of this unit (e.g. carton = 12 base units; gram = 0.001 when base is kg) */
  factorToBase: number
  salePrice: number | null
  barcode: string
  isBase: boolean
}

export interface Batch {
  id: string
  productId: string
  batchNumber: string
  productionDate: string
  expiryDate: string
  initialQtyBase: number
  remainingQtyBase: number
  unitCostBase: number
  supplierId: string | null
  purchaseInvoiceId: string | null
  isVirtualShortage?: boolean
  createdAt: string
}

export interface StockMovement {
  id: string
  productId: string
  batchId: string
  movementType: MovementType
  qtyChangeBase: number
  unitCostBase: number
  referenceType: 'sales_invoice' | 'purchase_invoice' | 'sale_return' | 'purchase_return' | 'stock_count' | 'manual_adjustment' | 'opening'
  referenceId: string
  referenceNumber: string
  reason: string
  notes: string
  date: string
  createdAt: string
}

export interface StockCountItem {
  productId: string
  productName: string
  batchId: string
  batchNumber: string
  systemQtyBase: number
  countedQtyBase: number
  diffQtyBase: number
  unitCostBase: number
  varianceValue: number
  reason: string
}

export interface StockCount {
  id: string
  countNumber: string
  date: string
  notes: string
  items: StockCountItem[]
  totalVarianceValue: number
  createdAt: string
}

export interface Customer {
  id: string
  name: string
  phone: string
  address: string
  openingBalance: number
  notes: string
  isActive: boolean
  createdAt: string
  updatedAt: string
}

export interface Supplier {
  id: string
  name: string
  phone: string
  address: string
  openingBalance: number
  notes: string
  isActive: boolean
  createdAt: string
  updatedAt: string
}

export interface BatchAllocation {
  batchId: string
  batchNumber: string
  expiryDate: string
  qtyBase: number
  unitCostBase: number
}

export interface SalesInvoice {
  id: string
  invoiceNumber: string
  date: string
  customerId: string | null
  customerName: string
  paymentMethod: PaymentMethod
  paidChannel: PaidChannel
  paymentStatus: PaymentStatus
  status: InvoiceStatus
  subtotal: number
  itemDiscountTotal: number
  invoiceDiscount: number
  taxRate: number
  taxAmount: number
  total: number
  paidAmount: number
  remainingAmount: number
  cogsTotal: number
  grossProfit: number
  returnedAmount: number
  returnedCogs: number
  notes: string
  idempotencyKey: string
  cancelReason: string
  cancelledAt: string | null
  createdAt: string
  updatedAt: string
}

export interface SalesInvoiceItem {
  id: string
  invoiceId: string
  productId: string
  productName: string
  unitName: string
  unitFactor: number
  qty: number
  qtyBase: number
  unitPrice: number
  itemDiscount: number
  lineTotal: number
  batchAllocations: BatchAllocation[]
  lineCogs: number
  lineProfit: number
  returnedQtyBase: number
}

export interface PurchaseInvoice {
  id: string
  invoiceNumber: string
  supplierInvoiceNumber: string
  date: string
  supplierId: string
  supplierName: string
  paymentMethod: PaymentMethod
  paidChannel: PaidChannel
  paymentStatus: PaymentStatus
  status: InvoiceStatus
  subtotal: number
  discount: number
  extraExpenses: number
  taxRate: number
  taxAmount: number
  total: number
  paidAmount: number
  remainingAmount: number
  returnedAmount: number
  notes: string
  idempotencyKey: string
  cancelReason: string
  cancelledAt: string | null
  createdAt: string
  updatedAt: string
}

export interface PurchaseInvoiceItem {
  id: string
  invoiceId: string
  productId: string
  productName: string
  unitName: string
  unitFactor: number
  qty: number
  qtyBase: number
  unitCost: number
  effectiveUnitCostBase: number
  lineTotal: number
  batchId: string
  batchNumber: string
  productionDate: string
  expiryDate: string
  returnedQtyBase: number
}

export interface ReturnDocument {
  id: string
  returnNumber: string
  kind: 'sale_return' | 'purchase_return'
  originalInvoiceId: string
  originalInvoiceNumber: string
  partyType: 'customer' | 'supplier' | null
  partyId: string | null
  partyName: string
  date: string
  totalAmount: number
  refundMethod: 'cash' | 'account' | 'partial'
  paidAmount: number
  paidChannel: PaidChannel
  accountAmount: number
  totalCogs: number
  reason: string
  items: Array<{
    invoiceItemId: string
    productId: string
    productName: string
    qtyBase: number
    unitPriceBase: number
    amount: number
    unitCostBase: number
    cogs: number
    batchId: string
    batchNumber: string
  }>
  idempotencyKey: string
  createdAt: string
}

export interface CashTransaction {
  id: string
  transactionNumber: string
  date: string
  type: CashTransactionType
  direction: 'in' | 'out'
  amount: number
  paymentMethod: PaidChannel
  referenceType: string
  referenceId: string
  referenceNumber: string
  partyType: 'customer' | 'supplier' | null
  partyId: string | null
  partyName: string
  categoryId: string | null
  description: string
  notes: string
  isReversed: boolean
  reversalOfId: string | null
  createdAt: string
}

export interface PartyTransaction {
  id: string
  partyType: 'customer' | 'supplier'
  partyId: string
  date: string
  type: 'opening' | 'invoice' | 'payment' | 'return' | 'cancel' | 'adjustment'
  /** Positive increases debt we are owed (customer) or owe (supplier) */
  debit: number
  credit: number
  balanceImpact: number
  referenceType: string
  referenceId: string
  referenceNumber: string
  description: string
  createdAt: string
}

export interface ExpenseCategory {
  id: string
  name: string
  createdAt: string
}

export interface Expense {
  id: string
  expenseNumber: string
  categoryId: string
  categoryName: string
  amount: number
  date: string
  paymentMethod: PaidChannel
  description: string
  notes: string
  cashTransactionId: string
  status: 'posted' | 'cancelled'
  cancelReason?: string
  createdAt: string
}

export interface AuditLog {
  id: string
  timestamp: string
  action: string
  entityType: string
  entityId: string
  entityRef: string
  summary: string
  details: string
}

export interface Counter {
  id: string
  year: number
  value: number
}

export interface BackupPayload {
  appName: 'نظام إدارة عالم الزراعة'
  schemaVersion: number
  exportedAt: string
  counts: Record<string, number>
  checksum: string
  data: {
    settings: AppSettings[]
    categories: Category[]
    products: Product[]
    productUnits: ProductUnit[]
    batches: Batch[]
    stockMovements: StockMovement[]
    stockCounts: StockCount[]
    customers: Customer[]
    suppliers: Supplier[]
    salesInvoices: SalesInvoice[]
    salesInvoiceItems: SalesInvoiceItem[]
    purchaseInvoices: PurchaseInvoice[]
    purchaseInvoiceItems: PurchaseInvoiceItem[]
    returns: ReturnDocument[]
    cashTransactions: CashTransaction[]
    partyTransactions: PartyTransaction[]
    expenseCategories: ExpenseCategory[]
    expenses: Expense[]
    auditLogs: AuditLog[]
    counters: Counter[]
  }
}
