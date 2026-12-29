import { db, type AlamAlZiraaDB } from '../db/database'
import type { Customer, PaidChannel, PartyTransaction, Supplier } from '../types/models'
import { todayISO } from '../utils/dates'
import { addMoney, generateId, roundMoney } from '../utils/math'
import { addAuditLog, assertNonNegative, assertPositive, nextDocumentNumber } from './helpers'

export async function getPartyBalance(
  partyType: 'customer' | 'supplier',
  partyId: string,
  targetDb: AlamAlZiraaDB = db
): Promise<number> {
  const txs = await targetDb.partyTransactions.where('[partyType+partyId]').equals([partyType, partyId]).toArray()
  return txs.reduce((sum, tx) => addMoney(sum, tx.balanceImpact), 0)
}

export async function getAllPartyBalances(
  partyType: 'customer' | 'supplier',
  targetDb: AlamAlZiraaDB = db
): Promise<Map<string, number>> {
  const txs = await targetDb.partyTransactions.where('partyType').equals(partyType).toArray()
  const map = new Map<string, number>()
  for (const tx of txs) {
    map.set(tx.partyId, addMoney(map.get(tx.partyId) ?? 0, tx.balanceImpact))
  }
  return map
}

export async function createCustomer(
  input: { name: string; phone?: string; address?: string; openingBalance?: number; notes?: string },
  targetDb: AlamAlZiraaDB = db
): Promise<Customer> {
  const name = input.name.trim()
  if (!name) throw new Error('اسم العميل مطلوب.')
  const opening = roundMoney(input.openingBalance ?? 0)
  assertNonNegative(opening, 'رصيد أول المدة يجب أن يكون صفراً أو أكبر.')

  return targetDb.transaction('rw', [targetDb.customers, targetDb.partyTransactions, targetDb.auditLogs], async () => {
    const now = new Date().toISOString()
    const customer: Customer = {
      id: generateId(),
      name,
      phone: (input.phone ?? '').trim(),
      address: (input.address ?? '').trim(),
      openingBalance: opening,
      notes: (input.notes ?? '').trim(),
      isActive: true,
      createdAt: now,
      updatedAt: now,
    }
    await targetDb.customers.add(customer)

    if (opening > 0) {
      await targetDb.partyTransactions.add({
        id: generateId(),
        partyType: 'customer',
        partyId: customer.id,
        date: todayISO(),
        type: 'opening',
        debit: opening,
        credit: 0,
        balanceImpact: opening,
        referenceType: 'opening',
        referenceId: customer.id,
        referenceNumber: 'OP-BAL',
        description: 'رصيد أول المدة (مديونية سابقة على العميل)',
        createdAt: now,
      })
    }

    await addAuditLog(targetDb, {
      action: 'CUSTOMER_CREATED',
      entityType: 'customer',
      entityId: customer.id,
      entityRef: customer.name,
      summary: `إضافة عميل جديد: ${customer.name}${opening > 0 ? ` برصيد أول مدة ${opening} ج.م` : ''}`,
    })
    return customer
  })
}

export async function updateCustomer(
  customerId: string,
  input: { name: string; phone?: string; address?: string; notes?: string },
  targetDb: AlamAlZiraaDB = db
): Promise<Customer> {
  const name = input.name.trim()
  if (!name) throw new Error('اسم العميل مطلوب.')
  return targetDb.transaction('rw', [targetDb.customers, targetDb.auditLogs], async () => {
    const existing = await targetDb.customers.get(customerId)
    if (!existing) throw new Error('العميل غير موجود.')
    const updated: Customer = {
      ...existing,
      name,
      phone: (input.phone ?? '').trim(),
      address: (input.address ?? '').trim(),
      notes: (input.notes ?? '').trim(),
      updatedAt: new Date().toISOString(),
    }
    await targetDb.customers.put(updated)
    await addAuditLog(targetDb, {
      action: 'CUSTOMER_UPDATED',
      entityType: 'customer',
      entityId: customerId,
      entityRef: updated.name,
      summary: `تعديل بيانات العميل: ${updated.name}`,
    })
    return updated
  })
}

export async function createSupplier(
  input: { name: string; phone?: string; address?: string; openingBalance?: number; notes?: string },
  targetDb: AlamAlZiraaDB = db
): Promise<Supplier> {
  const name = input.name.trim()
  if (!name) throw new Error('اسم المورد مطلوب.')
  const opening = roundMoney(input.openingBalance ?? 0)
  assertNonNegative(opening, 'رصيد أول المدة يجب أن يكون صفراً أو أكبر.')

  return targetDb.transaction('rw', [targetDb.suppliers, targetDb.partyTransactions, targetDb.auditLogs], async () => {
    const now = new Date().toISOString()
    const supplier: Supplier = {
      id: generateId(),
      name,
      phone: (input.phone ?? '').trim(),
      address: (input.address ?? '').trim(),
      openingBalance: opening,
      notes: (input.notes ?? '').trim(),
      isActive: true,
      createdAt: now,
      updatedAt: now,
    }
    await targetDb.suppliers.add(supplier)

    if (opening > 0) {
      await targetDb.partyTransactions.add({
        id: generateId(),
        partyType: 'supplier',
        partyId: supplier.id,
        date: todayISO(),
        type: 'opening',
        debit: 0,
        credit: opening,
        balanceImpact: opening,
        referenceType: 'opening',
        referenceId: supplier.id,
        referenceNumber: 'OP-BAL',
        description: 'رصيد أول المدة (مستحقات سابقة للمورد)',
        createdAt: now,
      })
    }

    await addAuditLog(targetDb, {
      action: 'SUPPLIER_CREATED',
      entityType: 'supplier',
      entityId: supplier.id,
      entityRef: supplier.name,
      summary: `إضافة مورد جديد: ${supplier.name}${opening > 0 ? ` برصيد أول مدة ${opening} ج.م` : ''}`,
    })
    return supplier
  })
}

export async function updateSupplier(
  supplierId: string,
  input: { name: string; phone?: string; address?: string; notes?: string },
  targetDb: AlamAlZiraaDB = db
): Promise<Supplier> {
  const name = input.name.trim()
  if (!name) throw new Error('اسم المورد مطلوب.')
  return targetDb.transaction('rw', [targetDb.suppliers, targetDb.auditLogs], async () => {
    const existing = await targetDb.suppliers.get(supplierId)
    if (!existing) throw new Error('المورد غير موجود.')
    const updated: Supplier = {
      ...existing,
      name,
      phone: (input.phone ?? '').trim(),
      address: (input.address ?? '').trim(),
      notes: (input.notes ?? '').trim(),
      updatedAt: new Date().toISOString(),
    }
    await targetDb.suppliers.put(updated)
    await addAuditLog(targetDb, {
      action: 'SUPPLIER_UPDATED',
      entityType: 'supplier',
      entityId: supplierId,
      entityRef: updated.name,
      summary: `تعديل بيانات المورد: ${updated.name}`,
    })
    return updated
  })
}

/**
 * Records a payment collected from a customer (updates both customer sub-ledger and cash register atomically).
 */
export async function collectFromCustomer(
  input: {
    customerId: string
    amount: number
    paymentMethod: PaidChannel
    date?: string
    notes?: string
  },
  targetDb: AlamAlZiraaDB = db
): Promise<string> {
  const amount = roundMoney(input.amount)
  assertPositive(amount, 'مبلغ التحصيل يجب أن يكون أكبر من الصفر.')

  return targetDb.transaction(
    'rw',
    [targetDb.customers, targetDb.partyTransactions, targetDb.cashTransactions, targetDb.counters, targetDb.auditLogs],
    async () => {
      const customer = await targetDb.customers.get(input.customerId)
      if (!customer) throw new Error('العميل غير موجود.')

      const refNum = await nextDocumentNumber(targetDb, 'CSH')
      const now = new Date().toISOString()
      const dateStr = input.date || todayISO()
      const cashId = generateId()

      await targetDb.cashTransactions.add({
        id: cashId,
        transactionNumber: refNum,
        date: dateStr,
        type: 'customer_collection',
        direction: 'in',
        amount,
        paymentMethod: input.paymentMethod,
        referenceType: 'customer_collection',
        referenceId: cashId,
        referenceNumber: refNum,
        partyType: 'customer',
        partyId: customer.id,
        partyName: customer.name,
        categoryId: null,
        description: `تحصيل من العميل: ${customer.name}`,
        notes: (input.notes ?? '').trim(),
        isReversed: false,
        reversalOfId: null,
        createdAt: now,
      })

      await targetDb.partyTransactions.add({
        id: generateId(),
        partyType: 'customer',
        partyId: customer.id,
        date: dateStr,
        type: 'payment',
        debit: 0,
        credit: amount,
        balanceImpact: -amount,
        referenceType: 'customer_collection',
        referenceId: cashId,
        referenceNumber: refNum,
        description: `سند قبض / تحصيل نقدي (${refNum})${input.notes ? ` - ${input.notes.trim()}` : ''}`,
        createdAt: now,
      })

      await addAuditLog(targetDb, {
        action: 'CUSTOMER_COLLECTION',
        entityType: 'customer',
        entityId: customer.id,
        entityRef: refNum,
        summary: `تحصيل مبلغ ${amount} ج.م من العميل ${customer.name}`,
      })

      return refNum
    }
  )
}

/**
 * Records a payment paid to a supplier (updates both supplier sub-ledger and cash register atomically).
 */
export async function paySupplier(
  input: {
    supplierId: string
    amount: number
    paymentMethod: PaidChannel
    date?: string
    notes?: string
  },
  targetDb: AlamAlZiraaDB = db
): Promise<string> {
  const amount = roundMoney(input.amount)
  assertPositive(amount, 'مبلغ السداد يجب أن يكون أكبر من الصفر.')

  return targetDb.transaction(
    'rw',
    [targetDb.suppliers, targetDb.partyTransactions, targetDb.cashTransactions, targetDb.counters, targetDb.auditLogs],
    async () => {
      const supplier = await targetDb.suppliers.get(input.supplierId)
      if (!supplier) throw new Error('المورد غير موجود.')

      const refNum = await nextDocumentNumber(targetDb, 'CSH')
      const now = new Date().toISOString()
      const dateStr = input.date || todayISO()
      const cashId = generateId()

      await targetDb.cashTransactions.add({
        id: cashId,
        transactionNumber: refNum,
        date: dateStr,
        type: 'supplier_payment',
        direction: 'out',
        amount,
        paymentMethod: input.paymentMethod,
        referenceType: 'supplier_payment',
        referenceId: cashId,
        referenceNumber: refNum,
        partyType: 'supplier',
        partyId: supplier.id,
        partyName: supplier.name,
        categoryId: null,
        description: `سداد للمورد: ${supplier.name}`,
        notes: (input.notes ?? '').trim(),
        isReversed: false,
        reversalOfId: null,
        createdAt: now,
      })

      await targetDb.partyTransactions.add({
        id: generateId(),
        partyType: 'supplier',
        partyId: supplier.id,
        date: dateStr,
        type: 'payment',
        debit: amount,
        credit: 0,
        balanceImpact: -amount,
        referenceType: 'supplier_payment',
        referenceId: cashId,
        referenceNumber: refNum,
        description: `سند صرف / سداد للمورد (${refNum})${input.notes ? ` - ${input.notes.trim()}` : ''}`,
        createdAt: now,
      })

      await addAuditLog(targetDb, {
        action: 'SUPPLIER_PAYMENT',
        entityType: 'supplier',
        entityId: supplier.id,
        entityRef: refNum,
        summary: `سداد مبلغ ${amount} ج.م للمورد ${supplier.name}`,
      })

      return refNum
    }
  )
}

export async function getPartyStatement(
  partyType: 'customer' | 'supplier',
  partyId: string,
  targetDb: AlamAlZiraaDB = db
): Promise<Array<PartyTransaction & { runningBalance: number }>> {
  const txs = await targetDb.partyTransactions.where('[partyType+partyId]').equals([partyType, partyId]).toArray()
  txs.sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt))
  let running = 0
  return txs.map((tx) => {
    running = addMoney(running, tx.balanceImpact)
    return { ...tx, runningBalance: running }
  })
}
