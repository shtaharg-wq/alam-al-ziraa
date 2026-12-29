import { DB_SCHEMA_VERSION, db, type AlamAlZiraaDB } from '../db/database'
import type { BackupPayload } from '../types/models'
import { sha256Hex, stableStringify } from '../utils/crypto'
import { todayISO } from '../utils/dates'
import { addAuditLog } from './helpers'

const REQUIRED_DATA_KEYS: Array<keyof BackupPayload['data']> = [
  'settings',
  'categories',
  'products',
  'productUnits',
  'batches',
  'stockMovements',
  'stockCounts',
  'customers',
  'suppliers',
  'salesInvoices',
  'salesInvoiceItems',
  'purchaseInvoices',
  'purchaseInvoiceItems',
  'returns',
  'cashTransactions',
  'partyTransactions',
  'expenseCategories',
  'expenses',
  'auditLogs',
  'counters',
]

export async function buildBackupPayload(targetDb: AlamAlZiraaDB = db): Promise<BackupPayload> {
  const data: BackupPayload['data'] = {
    settings: await targetDb.settings.toArray(),
    categories: await targetDb.categories.toArray(),
    products: await targetDb.products.toArray(),
    productUnits: await targetDb.productUnits.toArray(),
    batches: await targetDb.batches.toArray(),
    stockMovements: await targetDb.stockMovements.toArray(),
    stockCounts: await targetDb.stockCounts.toArray(),
    customers: await targetDb.customers.toArray(),
    suppliers: await targetDb.suppliers.toArray(),
    salesInvoices: await targetDb.salesInvoices.toArray(),
    salesInvoiceItems: await targetDb.salesInvoiceItems.toArray(),
    purchaseInvoices: await targetDb.purchaseInvoices.toArray(),
    purchaseInvoiceItems: await targetDb.purchaseInvoiceItems.toArray(),
    returns: await targetDb.returns.toArray(),
    cashTransactions: await targetDb.cashTransactions.toArray(),
    partyTransactions: await targetDb.partyTransactions.toArray(),
    expenseCategories: await targetDb.expenseCategories.toArray(),
    expenses: await targetDb.expenses.toArray(),
    auditLogs: await targetDb.auditLogs.toArray(),
    counters: await targetDb.counters.toArray(),
  }

  const counts: Record<string, number> = {}
  for (const key of REQUIRED_DATA_KEYS) {
    counts[key] = data[key].length
  }

  const checksum = await sha256Hex(stableStringify(data))

  return {
    appName: 'نظام إدارة عالم الزراعة',
    schemaVersion: DB_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    counts,
    checksum,
    data,
  }
}

export async function exportBackupJSON(targetDb: AlamAlZiraaDB = db): Promise<{ filename: string; payload: BackupPayload }> {
  const payload = await buildBackupPayload(targetDb)
  const json = JSON.stringify(payload, null, 2)
  const filename = `alam-al-ziraa-backup-${todayISO()}.json`

  const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
  triggerDownload(blob, filename)

  await targetDb.settings.update('app', { lastBackupAt: payload.exportedAt })
  await addAuditLog(targetDb, {
    action: 'BACKUP_EXPORTED',
    entityType: 'backup',
    entityId: payload.checksum.slice(0, 12),
    entityRef: filename,
    summary: `إنشاء نسخة احتياطية كاملة (${Object.values(payload.counts).reduce((a, b) => a + b, 0)} سجل)`,
  })

  return { filename, payload }
}

export interface BackupValidationResult {
  valid: boolean
  error?: string
  payload?: BackupPayload
  summary?: {
    exportedAt: string
    schemaVersion: number
    products: number
    salesInvoices: number
    purchaseInvoices: number
    customers: number
    suppliers: number
    cashTransactions: number
    totalRecords: number
  }
}

export async function validateBackupJSON(rawText: string): Promise<BackupValidationResult> {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { valid: false, error: 'الملف تالف أو ليس بصيغة JSON صالحة.' }
  }

  if (!parsed || typeof parsed !== 'object') {
    return { valid: false, error: 'محتوى ملف النسخة الاحتياطية غير صالح.' }
  }

  const candidate = parsed as Partial<BackupPayload>
  if (candidate.appName !== 'نظام إدارة عالم الزراعة') {
    return { valid: false, error: 'هذا الملف لا يخص تطبيق "نظام إدارة عالم الزراعة".' }
  }
  if (!candidate.schemaVersion || candidate.schemaVersion > DB_SCHEMA_VERSION) {
    return {
      valid: false,
      error: `إصدار قاعدة البيانات في النسخة (${candidate.schemaVersion}) غير متوافق مع هذا الإصدار (${DB_SCHEMA_VERSION}).`,
    }
  }
  if (!candidate.data || typeof candidate.data !== 'object') {
    return { valid: false, error: 'النسخة الاحتياطية لا تحتوي على قسم البيانات.' }
  }

  for (const key of REQUIRED_DATA_KEYS) {
    if (!Array.isArray(candidate.data[key])) {
      return { valid: false, error: `النسخة الاحتياطية ناقصة: الجدول "${key}" غير موجود أو تالف.` }
    }
  }

  // Verify SHA-256 integrity checksum to detect tampered/corrupted files
  const recomputed = await sha256Hex(stableStringify(candidate.data))
  if (!candidate.checksum || candidate.checksum !== recomputed) {
    return {
      valid: false,
      error: 'فشل التحقق من سلامة البيانات (Checksum غير مطابق). قد يكون الملف معدلاً أو تالفاً.',
    }
  }

  // Verify uniqueness of primary IDs within each table to prevent duplicate corruption
  for (const key of REQUIRED_DATA_KEYS) {
    const arr = candidate.data[key] as Array<{ id?: string }>
    const ids = new Set<string>()
    for (const row of arr) {
      if (!row || typeof row !== 'object' || !row.id) {
        return { valid: false, error: `يوجد سجل غير صالح بدون معرّف في الجدول "${key}".` }
      }
      if (ids.has(row.id)) {
        return { valid: false, error: `يوجد معرّف مكرر داخل الجدول "${key}". تم رفض الاستعادة منعاً لتكرار البيانات.` }
      }
      ids.add(row.id)
    }
  }

  const totalRecords = REQUIRED_DATA_KEYS.reduce((sum, key) => sum + candidate.data![key].length, 0)

  return {
    valid: true,
    payload: candidate as BackupPayload,
    summary: {
      exportedAt: candidate.exportedAt ?? '',
      schemaVersion: candidate.schemaVersion,
      products: candidate.data.products.length,
      salesInvoices: candidate.data.salesInvoices.length,
      purchaseInvoices: candidate.data.purchaseInvoices.length,
      customers: candidate.data.customers.length,
      suppliers: candidate.data.suppliers.length,
      cashTransactions: candidate.data.cashTransactions.length,
      totalRecords,
    },
  }
}

/**
 * Atomically restores a validated backup JSON into IndexedDB inside a single readwrite transaction.
 * Clears current tables and inserts exact backup rows — zero partial restores, zero duplication.
 */
export async function restoreBackupPayload(payload: BackupPayload, targetDb: AlamAlZiraaDB = db): Promise<void> {
  const tables = [
    targetDb.settings,
    targetDb.categories,
    targetDb.products,
    targetDb.productUnits,
    targetDb.batches,
    targetDb.stockMovements,
    targetDb.stockCounts,
    targetDb.customers,
    targetDb.suppliers,
    targetDb.salesInvoices,
    targetDb.salesInvoiceItems,
    targetDb.purchaseInvoices,
    targetDb.purchaseInvoiceItems,
    targetDb.returns,
    targetDb.cashTransactions,
    targetDb.partyTransactions,
    targetDb.expenseCategories,
    targetDb.expenses,
    targetDb.auditLogs,
    targetDb.counters,
  ]

  await targetDb.transaction('rw', tables, async () => {
    for (const table of tables) {
      await table.clear()
    }
    const d = payload.data
    if (d.settings.length) await targetDb.settings.bulkAdd(d.settings)
    if (d.categories.length) await targetDb.categories.bulkAdd(d.categories)
    if (d.products.length) await targetDb.products.bulkAdd(d.products)
    if (d.productUnits.length) await targetDb.productUnits.bulkAdd(d.productUnits)
    if (d.batches.length) await targetDb.batches.bulkAdd(d.batches)
    if (d.stockMovements.length) await targetDb.stockMovements.bulkAdd(d.stockMovements)
    if (d.stockCounts.length) await targetDb.stockCounts.bulkAdd(d.stockCounts)
    if (d.customers.length) await targetDb.customers.bulkAdd(d.customers)
    if (d.suppliers.length) await targetDb.suppliers.bulkAdd(d.suppliers)
    if (d.salesInvoices.length) await targetDb.salesInvoices.bulkAdd(d.salesInvoices)
    if (d.salesInvoiceItems.length) await targetDb.salesInvoiceItems.bulkAdd(d.salesInvoiceItems)
    if (d.purchaseInvoices.length) await targetDb.purchaseInvoices.bulkAdd(d.purchaseInvoices)
    if (d.purchaseInvoiceItems.length) await targetDb.purchaseInvoiceItems.bulkAdd(d.purchaseInvoiceItems)
    if (d.returns.length) await targetDb.returns.bulkAdd(d.returns)
    if (d.cashTransactions.length) await targetDb.cashTransactions.bulkAdd(d.cashTransactions)
    if (d.partyTransactions.length) await targetDb.partyTransactions.bulkAdd(d.partyTransactions)
    if (d.expenseCategories.length) await targetDb.expenseCategories.bulkAdd(d.expenseCategories)
    if (d.expenses.length) await targetDb.expenses.bulkAdd(d.expenses)
    if (d.auditLogs.length) await targetDb.auditLogs.bulkAdd(d.auditLogs)
    if (d.counters.length) await targetDb.counters.bulkAdd(d.counters)

    await addAuditLog(targetDb, {
      action: 'BACKUP_RESTORED',
      entityType: 'backup',
      entityId: payload.checksum.slice(0, 12),
      entityRef: payload.exportedAt,
      summary: `استعادة نسخة احتياطية كاملة بتاريخ ${payload.exportedAt.slice(0, 10)}`,
    })
  })
}

export async function exportRowsToExcel(
  rows: Array<Record<string, unknown>>,
  sheetName: string,
  fileName: string
): Promise<void> {
  const XLSX = await import('xlsx')
  const ws = XLSX.utils.json_to_sheet(rows)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31))
  XLSX.writeFile(wb, `${fileName}.xlsx`)
}

export async function exportRowsToCSV(rows: Array<Record<string, unknown>>, fileName: string): Promise<void> {
  const XLSX = await import('xlsx')
  const ws = XLSX.utils.json_to_sheet(rows)
  const csv = '\uFEFF' + XLSX.utils.sheet_to_csv(ws) // UTF-8 BOM so Excel opens Arabic properly
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  triggerDownload(blob, `${fileName}.csv`)
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
