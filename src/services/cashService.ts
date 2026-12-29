import { db, type AlamAlZiraaDB } from '../db/database'
import type { CashTransaction, Expense, ExpenseCategory, PaidChannel } from '../types/models'
import { todayISO } from '../utils/dates'
import { addMoney, generateId, roundMoney, subMoney } from '../utils/math'
import { addAuditLog, assertPositive, nextDocumentNumber } from './helpers'

export async function getCashBalance(targetDb: AlamAlZiraaDB = db): Promise<number> {
  const txs = await targetDb.cashTransactions.toArray()
  let balance = 0
  for (const tx of txs) {
    balance = tx.direction === 'in' ? addMoney(balance, tx.amount) : subMoney(balance, tx.amount)
  }
  return balance
}

export async function createExpenseCategory(name: string, targetDb: AlamAlZiraaDB = db): Promise<ExpenseCategory> {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('اسم بند المصروف مطلوب.')
  const dup = await targetDb.expenseCategories.where('name').equals(trimmed).first()
  if (dup) throw new Error('هذا البند موجود بالفعل.')
  const cat: ExpenseCategory = { id: generateId(), name: trimmed, createdAt: new Date().toISOString() }
  await targetDb.expenseCategories.add(cat)
  return cat
}

export async function recordExpense(
  input: {
    categoryId: string
    amount: number
    date?: string
    paymentMethod: PaidChannel
    description: string
    notes?: string
  },
  targetDb: AlamAlZiraaDB = db
): Promise<Expense> {
  const amount = roundMoney(input.amount)
  assertPositive(amount, 'قيمة المصروف يجب أن تكون أكبر من الصفر.')
  const description = input.description.trim()
  if (!description) throw new Error('وصف المصروف مطلوب.')

  return targetDb.transaction(
    'rw',
    [targetDb.expenses, targetDb.expenseCategories, targetDb.cashTransactions, targetDb.counters, targetDb.auditLogs],
    async () => {
      const cat = await targetDb.expenseCategories.get(input.categoryId)
      if (!cat) throw new Error('تصنيف المصروف غير موجود.')

      const expenseNumber = await nextDocumentNumber(targetDb, 'EXP')
      const cashNumber = await nextDocumentNumber(targetDb, 'CSH')
      const now = new Date().toISOString()
      const dateStr = input.date || todayISO()
      const expId = generateId()
      const cashId = generateId()

      await targetDb.cashTransactions.add({
        id: cashId,
        transactionNumber: cashNumber,
        date: dateStr,
        type: 'expense',
        direction: 'out',
        amount,
        paymentMethod: input.paymentMethod,
        referenceType: 'expense',
        referenceId: expId,
        referenceNumber: expenseNumber,
        partyType: null,
        partyId: null,
        partyName: '',
        categoryId: cat.id,
        description: `مصروف (${cat.name}): ${description}`,
        notes: (input.notes ?? '').trim(),
        isReversed: false,
        reversalOfId: null,
        createdAt: now,
      })

      const expense: Expense = {
        id: expId,
        expenseNumber,
        categoryId: cat.id,
        categoryName: cat.name,
        amount,
        date: dateStr,
        paymentMethod: input.paymentMethod,
        description,
        notes: (input.notes ?? '').trim(),
        cashTransactionId: cashId,
        status: 'posted',
        createdAt: now,
      }
      await targetDb.expenses.add(expense)

      await addAuditLog(targetDb, {
        action: 'EXPENSE_RECORDED',
        entityType: 'expense',
        entityId: expId,
        entityRef: expenseNumber,
        summary: `تسجيل مصروف (${cat.name}) بقيمة ${amount} ج.م: ${description}`,
      })

      return expense
    }
  )
}

export async function cancelExpense(expenseId: string, reason: string, targetDb: AlamAlZiraaDB = db): Promise<void> {
  const cleanReason = reason.trim()
  if (!cleanReason) throw new Error('يجب إدخال سبب إلغاء المصروف.')

  await targetDb.transaction(
    'rw',
    [targetDb.expenses, targetDb.cashTransactions, targetDb.counters, targetDb.auditLogs],
    async () => {
      const exp = await targetDb.expenses.get(expenseId)
      if (!exp) throw new Error('المصروف غير موجود.')
      if (exp.status === 'cancelled') throw new Error('هذا المصروف ملغي بالفعل.')

      const refNum = await nextDocumentNumber(targetDb, 'CSH')
      const now = new Date().toISOString()

      await targetDb.expenses.update(expenseId, { status: 'cancelled', cancelReason: cleanReason })
      await targetDb.cashTransactions.update(exp.cashTransactionId, { isReversed: true })
      await targetDb.cashTransactions.add({
        id: generateId(),
        transactionNumber: refNum,
        date: todayISO(),
        type: 'other_income',
        direction: 'in',
        amount: exp.amount,
        paymentMethod: exp.paymentMethod,
        referenceType: 'expense_cancel',
        referenceId: expenseId,
        referenceNumber: exp.expenseNumber,
        partyType: null,
        partyId: null,
        partyName: '',
        categoryId: exp.categoryId,
        description: `عكس إلغاء مصروف (${exp.expenseNumber}): ${cleanReason}`,
        notes: '',
        isReversed: true,
        reversalOfId: exp.cashTransactionId,
        createdAt: now,
      })

      await addAuditLog(targetDb, {
        action: 'EXPENSE_CANCELLED',
        entityType: 'expense',
        entityId: expenseId,
        entityRef: exp.expenseNumber,
        summary: `إلغاء مصروف ${exp.expenseNumber} بقيمة ${exp.amount} ج.م - السبب: ${cleanReason}`,
      })
    }
  )
}

export async function recordManualCashMovement(
  input: {
    type: 'opening_balance' | 'other_income' | 'capital_addition' | 'owner_withdrawal'
    amount: number
    paymentMethod: PaidChannel
    date?: string
    description: string
    notes?: string
  },
  targetDb: AlamAlZiraaDB = db
): Promise<CashTransaction> {
  const amount = roundMoney(input.amount)
  assertPositive(amount, 'المبلغ يجب أن يكون أكبر من الصفر.')
  const description = input.description.trim()
  if (!description) throw new Error('الوصف مطلوب.')

  const direction: 'in' | 'out' = input.type === 'owner_withdrawal' ? 'out' : 'in'

  return targetDb.transaction('rw', [targetDb.cashTransactions, targetDb.counters, targetDb.auditLogs], async () => {
    const refNum = await nextDocumentNumber(targetDb, 'CSH')
    const now = new Date().toISOString()
    const id = generateId()
    const tx: CashTransaction = {
      id,
      transactionNumber: refNum,
      date: input.date || todayISO(),
      type: input.type,
      direction,
      amount,
      paymentMethod: input.paymentMethod,
      referenceType: input.type,
      referenceId: id,
      referenceNumber: refNum,
      partyType: null,
      partyId: null,
      partyName: '',
      categoryId: null,
      description,
      notes: (input.notes ?? '').trim(),
      isReversed: false,
      reversalOfId: null,
      createdAt: now,
    }
    await targetDb.cashTransactions.add(tx)
    await addAuditLog(targetDb, {
      action: `CASH_${input.type.toUpperCase()}`,
      entityType: 'cash',
      entityId: id,
      entityRef: refNum,
      summary: `حركة خزنة (${direction === 'in' ? 'وارد' : 'صادر'}) ${amount} ج.م: ${description}`,
    })
    return tx
  })
}
