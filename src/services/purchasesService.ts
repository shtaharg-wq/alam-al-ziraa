import { db, type AlamAlZiraaDB } from '../db/database'
import type {
  PaidChannel,
  PaymentMethod,
  PaymentStatus,
  PurchaseInvoice,
  PurchaseInvoiceItem,
  ReturnDocument,
} from '../types/models'
import { todayISO } from '../utils/dates'
import { addMoney, addQty, d, generateId, mulQty, roundCost, roundMoney, roundQty, subMoney, subQty } from '../utils/math'
import { addAuditLog, assertNonNegative, assertPositive, nextDocumentNumber } from './helpers'

export interface PurchaseLineInput {
  productId: string
  unitName: string
  unitFactor: number
  qty: number
  unitCost: number
  batchNumber?: string
  productionDate?: string
  expiryDate?: string
}

export interface CreatePurchaseInput {
  date?: string
  supplierId: string
  supplierInvoiceNumber?: string
  paymentMethod: PaymentMethod
  paidChannel: PaidChannel
  paidAmount: number
  discount: number
  extraExpenses: number
  taxRate?: number
  notes?: string
  items: PurchaseLineInput[]
  idempotencyKey?: string
}

export async function postPurchaseInvoice(
  input: CreatePurchaseInput,
  targetDb: AlamAlZiraaDB = db
): Promise<{ invoice: PurchaseInvoice; items: PurchaseInvoiceItem[]; alreadyPosted?: boolean }> {
  if (!input.items.length) throw new Error('يجب إضافة صنف واحد على الأقل لفاتورة الشراء.')
  if (!input.supplierId) throw new Error('يجب اختيار المورد.')
  assertNonNegative(input.discount, 'الخصم لا يمكن أن يكون سالباً.')
  assertNonNegative(input.extraExpenses, 'المصروفات الإضافية لا يمكن أن تكون سالبة.')
  assertNonNegative(input.paidAmount, 'المبلغ المدفوع لا يمكن أن يكون سالباً.')

  const idempotencyKey = input.idempotencyKey || generateId()

  return targetDb.transaction(
    'rw',
    [
      targetDb.settings,
      targetDb.products,
      targetDb.batches,
      targetDb.stockMovements,
      targetDb.suppliers,
      targetDb.purchaseInvoices,
      targetDb.purchaseInvoiceItems,
      targetDb.cashTransactions,
      targetDb.partyTransactions,
      targetDb.counters,
      targetDb.auditLogs,
    ],
    async () => {
      const existingByKey = await targetDb.purchaseInvoices.where('idempotencyKey').equals(idempotencyKey).first()
      if (existingByKey) {
        const existingItems = await targetDb.purchaseInvoiceItems.where('invoiceId').equals(existingByKey.id).toArray()
        return { invoice: existingByKey, items: existingItems, alreadyPosted: true }
      }

      const supplier = await targetDb.suppliers.get(input.supplierId)
      if (!supplier) throw new Error('المورد المحدد غير موجود.')

      const settings = await targetDb.settings.get('app')
      const taxRate = input.taxRate !== undefined ? input.taxRate : settings?.enableTax ? settings.defaultTaxRate : 0
      assertNonNegative(taxRate, 'نسبة الضريبة غير صالحة.')

      const invoiceId = generateId()
      const invoiceNumber = await nextDocumentNumber(targetDb, 'PUR')
      const now = new Date().toISOString()
      const dateStr = input.date || todayISO()

      let subtotalDec = d(0)
      const prepared: Array<{ raw: PurchaseLineInput; productName: string; qtyBase: number; lineTotal: number }> = []

      for (const line of input.items) {
        assertPositive(line.qty, 'الكمية يجب أن تكون أكبر من الصفر.')
        assertPositive(line.unitFactor, 'معامل الوحدة غير صالح.')
        assertNonNegative(line.unitCost, 'سعر الشراء غير صالح.')

        const product = await targetDb.products.get(line.productId)
        if (!product) throw new Error('أحد الأصناف المختارة غير موجود.')

        const qtyBase = mulQty(line.qty, line.unitFactor)
        const lineTotal = roundMoney(d(line.qty).times(d(line.unitCost)))
        subtotalDec = subtotalDec.plus(d(lineTotal))
        prepared.push({ raw: line, productName: product.name, qtyBase, lineTotal })
      }

      const subtotal = roundMoney(subtotalDec)
      const discount = roundMoney(input.discount)
      if (discount > subtotal) throw new Error('الخصم أكبر من إجمالي قيمة المشتريات.')

      const extraExpenses = roundMoney(input.extraExpenses)
      const netMerchandise = subMoney(subtotal, discount)
      const taxAmount = taxRate > 0 ? roundMoney(d(netMerchandise).times(d(taxRate)).dividedBy(100)) : 0
      // Total payable to supplier includes merchandise net + tax (extraExpenses capitalized into inventory cost)
      const total = addMoney(netMerchandise, taxAmount)
      // Note: extraExpenses (like freight/unloading) is added to batch inventory cost & recorded as purchase total if paid separately?
      // Let's handle clearly: total invoice payable = netMerchandise + extraExpenses + taxAmount so supplier/cash accounts match cleanly!
      const grandTotal = addMoney(total, extraExpenses)

      const paidAmount = roundMoney(input.paidAmount)
      if (paidAmount > grandTotal) {
        throw new Error('المبلغ المدفوع أكبر من إجمالي الفاتورة.')
      }
      const remainingAmount = subMoney(grandTotal, paidAmount)
      const paymentStatus: PaymentStatus = remainingAmount === 0 ? 'paid' : paidAmount === 0 ? 'credit' : 'partial'
      const paymentMethod: PaymentMethod =
        paymentStatus === 'credit' ? 'credit' : paymentStatus === 'partial' ? 'mixed' : input.paymentMethod

      // Landed cost pool = subtotal - discount + extraExpenses (allocated proportionally across lines)
      const landedCostPool = addMoney(netMerchandise, extraExpenses)
      const invoiceItems: PurchaseInvoiceItem[] = []

      for (let i = 0; i < prepared.length; i++) {
        const p = prepared[i]
        const weight = subtotal > 0 ? d(p.lineTotal).dividedBy(d(subtotal)) : d(1).dividedBy(prepared.length)
        const lineLandedCost = d(landedCostPool).times(weight)
        const effectiveUnitCostBase = roundCost(lineLandedCost.dividedBy(d(p.qtyBase)))

        const batchId = generateId()
        const batchNumber =
          (p.raw.batchNumber ?? '').trim() || `B-${invoiceNumber.slice(-4)}-${i + 1}`

        await targetDb.batches.add({
          id: batchId,
          productId: p.raw.productId,
          batchNumber,
          productionDate: (p.raw.productionDate ?? '').trim(),
          expiryDate: (p.raw.expiryDate ?? '').trim(),
          initialQtyBase: p.qtyBase,
          remainingQtyBase: p.qtyBase,
          unitCostBase: effectiveUnitCostBase,
          supplierId: supplier.id,
          purchaseInvoiceId: invoiceId,
          createdAt: now,
        })

        await targetDb.stockMovements.add({
          id: generateId(),
          productId: p.raw.productId,
          batchId,
          movementType: 'purchase',
          qtyChangeBase: p.qtyBase,
          unitCostBase: effectiveUnitCostBase,
          referenceType: 'purchase_invoice',
          referenceId: invoiceId,
          referenceNumber: invoiceNumber,
          reason: `توريد فاتورة شراء رقم ${invoiceNumber}`,
          notes: extraExpenses > 0 ? `شامل نصيب المصروفات الإضافية (${extraExpenses} ج.م)` : '',
          date: dateStr,
          createdAt: now,
        })

        // Update product default reference purchasePrice (does NOT alter historical batch costs)
        await targetDb.products.update(p.raw.productId, {
          purchasePrice: effectiveUnitCostBase,
          updatedAt: now,
        })

        invoiceItems.push({
          id: generateId(),
          invoiceId,
          productId: p.raw.productId,
          productName: p.productName,
          unitName: p.raw.unitName,
          unitFactor: p.raw.unitFactor,
          qty: roundQty(p.raw.qty),
          qtyBase: p.qtyBase,
          unitCost: roundCost(p.raw.unitCost),
          effectiveUnitCostBase,
          lineTotal: p.lineTotal,
          batchId,
          batchNumber,
          productionDate: (p.raw.productionDate ?? '').trim(),
          expiryDate: (p.raw.expiryDate ?? '').trim(),
          returnedQtyBase: 0,
        })
      }

      const invoice: PurchaseInvoice = {
        id: invoiceId,
        invoiceNumber,
        supplierInvoiceNumber: (input.supplierInvoiceNumber ?? '').trim(),
        date: dateStr,
        supplierId: supplier.id,
        supplierName: supplier.name,
        paymentMethod,
        paidChannel: input.paidChannel,
        paymentStatus,
        status: 'posted',
        subtotal,
        discount,
        extraExpenses,
        taxRate,
        taxAmount,
        total: grandTotal,
        paidAmount,
        remainingAmount,
        returnedAmount: 0,
        notes: (input.notes ?? '').trim(),
        idempotencyKey,
        cancelReason: '',
        cancelledAt: null,
        createdAt: now,
        updatedAt: now,
      }

      await targetDb.purchaseInvoices.add(invoice)
      await targetDb.purchaseInvoiceItems.bulkAdd(invoiceItems)

      if (paidAmount > 0) {
        const cashNum = await nextDocumentNumber(targetDb, 'CSH')
        await targetDb.cashTransactions.add({
          id: generateId(),
          transactionNumber: cashNum,
          date: dateStr,
          type: 'purchase_payment',
          direction: 'out',
          amount: paidAmount,
          paymentMethod: input.paidChannel,
          referenceType: 'purchase_invoice',
          referenceId: invoiceId,
          referenceNumber: invoiceNumber,
          partyType: 'supplier',
          partyId: supplier.id,
          partyName: supplier.name,
          categoryId: null,
          description: `سداد فاتورة شراء رقم ${invoiceNumber}`,
          notes: '',
          isReversed: false,
          reversalOfId: null,
          createdAt: now,
        })
      }

      await targetDb.partyTransactions.add({
        id: generateId(),
        partyType: 'supplier',
        partyId: supplier.id,
        date: dateStr,
        type: 'invoice',
        debit: 0,
        credit: grandTotal,
        balanceImpact: grandTotal,
        referenceType: 'purchase_invoice',
        referenceId: invoiceId,
        referenceNumber: invoiceNumber,
        description: `فاتورة شراء رقم ${invoiceNumber}${input.supplierInvoiceNumber ? ` (فاتورة مورد: ${input.supplierInvoiceNumber})` : ''}`,
        createdAt: now,
      })

      if (paidAmount > 0) {
        await targetDb.partyTransactions.add({
          id: generateId(),
          partyType: 'supplier',
          partyId: supplier.id,
          date: dateStr,
          type: 'payment',
          debit: paidAmount,
          credit: 0,
          balanceImpact: -paidAmount,
          referenceType: 'purchase_invoice',
          referenceId: invoiceId,
          referenceNumber: invoiceNumber,
          description: `دفعة مقدمة على فاتورة شراء رقم ${invoiceNumber}`,
          createdAt: now,
        })
      }

      await addAuditLog(targetDb, {
        action: 'PURCHASE_POSTED',
        entityType: 'purchase_invoice',
        entityId: invoiceId,
        entityRef: invoiceNumber,
        summary: `اعتماد فاتورة شراء ${invoiceNumber} من ${supplier.name} بمبلغ ${grandTotal} ج.م (المدفوع: ${paidAmount} ج.م)`,
      })

      return { invoice, items: invoiceItems }
    }
  )
}

export async function cancelPurchaseInvoice(
  invoiceId: string,
  reason: string,
  targetDb: AlamAlZiraaDB = db
): Promise<void> {
  const cleanReason = reason.trim()
  if (!cleanReason) throw new Error('يجب إدخال سبب إلغاء فاتورة الشراء.')

  await targetDb.transaction(
    'rw',
    [
      targetDb.purchaseInvoices,
      targetDb.purchaseInvoiceItems,
      targetDb.batches,
      targetDb.stockMovements,
      targetDb.cashTransactions,
      targetDb.partyTransactions,
      targetDb.counters,
      targetDb.auditLogs,
    ],
    async () => {
      const invoice = await targetDb.purchaseInvoices.get(invoiceId)
      if (!invoice) throw new Error('فاتورة الشراء غير موجودة.')
      if (invoice.status === 'cancelled') throw new Error('هذه الفاتورة ملغية بالفعل.')
      if (invoice.returnedAmount > 0) throw new Error('لا يمكن إلغاء فاتورة تم تسجيل مرتجع عليها بالفعل.')

      const items = await targetDb.purchaseInvoiceItems.where('invoiceId').equals(invoiceId).toArray()
      // Verify all batches still have their full purchased quantities untouched
      for (const item of items) {
        const batch = await targetDb.batches.get(item.batchId)
        if (!batch || batch.remainingQtyBase < item.qtyBase) {
          throw new Error(
            `لا يمكن إلغاء الفاتورة لأن جزءاً من التشغيلة "${item.batchNumber}" للصنف "${item.productName}" قد تم صرفه بالفعل. استخدم مرتجع المشتريات للكمية المتبقية.`
          )
        }
      }

      const now = new Date().toISOString()
      const dateStr = todayISO()

      for (const item of items) {
        const batch = await targetDb.batches.get(item.batchId)!
        await targetDb.batches.update(item.batchId, {
          remainingQtyBase: subQty(batch!.remainingQtyBase, item.qtyBase),
        })
        await targetDb.stockMovements.add({
          id: generateId(),
          productId: item.productId,
          batchId: item.batchId,
          movementType: 'purchase_cancel',
          qtyChangeBase: -item.qtyBase,
          unitCostBase: item.effectiveUnitCostBase,
          referenceType: 'purchase_invoice',
          referenceId: invoiceId,
          referenceNumber: invoice.invoiceNumber,
          reason: `إلغاء فاتورة شراء ${invoice.invoiceNumber}: ${cleanReason}`,
          notes: '',
          date: dateStr,
          createdAt: now,
        })
      }

      if (invoice.paidAmount > 0) {
        const cashNum = await nextDocumentNumber(targetDb, 'CSH')
        await targetDb.cashTransactions.add({
          id: generateId(),
          transactionNumber: cashNum,
          date: dateStr,
          type: 'purchase_cancel_receipt',
          direction: 'in',
          amount: invoice.paidAmount,
          paymentMethod: invoice.paidChannel,
          referenceType: 'purchase_invoice_cancel',
          referenceId: invoiceId,
          referenceNumber: invoice.invoiceNumber,
          partyType: 'supplier',
          partyId: invoice.supplierId,
          partyName: invoice.supplierName,
          categoryId: null,
          description: `استرداد مبلغ إلغاء فاتورة شراء ${invoice.invoiceNumber}: ${cleanReason}`,
          notes: '',
          isReversed: true,
          reversalOfId: invoiceId,
          createdAt: now,
        })
      }

      await targetDb.partyTransactions.add({
        id: generateId(),
        partyType: 'supplier',
        partyId: invoice.supplierId,
        date: dateStr,
        type: 'cancel',
        debit: invoice.total,
        credit: 0,
        balanceImpact: -invoice.total,
        referenceType: 'purchase_invoice_cancel',
        referenceId: invoiceId,
        referenceNumber: invoice.invoiceNumber,
        description: `عكس فاتورة شراء ملغية ${invoice.invoiceNumber}: ${cleanReason}`,
        createdAt: now,
      })
      if (invoice.paidAmount > 0) {
        await targetDb.partyTransactions.add({
          id: generateId(),
          partyType: 'supplier',
          partyId: invoice.supplierId,
          date: dateStr,
          type: 'cancel',
          debit: 0,
          credit: invoice.paidAmount,
          balanceImpact: invoice.paidAmount,
          referenceType: 'purchase_invoice_cancel',
          referenceId: invoiceId,
          referenceNumber: invoice.invoiceNumber,
          description: `عكس دفعة فاتورة شراء ملغية ${invoice.invoiceNumber}`,
          createdAt: now,
        })
      }

      await targetDb.purchaseInvoices.update(invoiceId, {
        status: 'cancelled',
        cancelReason: cleanReason,
        cancelledAt: now,
        updatedAt: now,
      })

      await addAuditLog(targetDb, {
        action: 'PURCHASE_CANCELLED',
        entityType: 'purchase_invoice',
        entityId: invoiceId,
        entityRef: invoice.invoiceNumber,
        summary: `إلغاء فاتورة شراء ${invoice.invoiceNumber} - السبب: ${cleanReason}`,
      })
    }
  )
}

export async function recordPurchaseReturn(
  input: {
    originalInvoiceId: string
    date?: string
    reason: string
    refundMethod: 'cash' | 'account' | 'partial'
    cashReceivedAmount?: number
    paidChannel: PaidChannel
    items: Array<{ invoiceItemId: string; returnQtyBase: number }>
    idempotencyKey?: string
  },
  targetDb: AlamAlZiraaDB = db
): Promise<ReturnDocument> {
  const cleanReason = input.reason.trim()
  if (!cleanReason) throw new Error('يجب إدخال سبب مرتجع المشتريات.')
  const activeLines = input.items.filter((i) => i.returnQtyBase > 0)
  if (!activeLines.length) throw new Error('يجب تحديد كمية مرتجعة لصنف واحد على الأقل.')

  const idempotencyKey = input.idempotencyKey || generateId()

  return targetDb.transaction(
    'rw',
    [
      targetDb.purchaseInvoices,
      targetDb.purchaseInvoiceItems,
      targetDb.batches,
      targetDb.stockMovements,
      targetDb.returns,
      targetDb.cashTransactions,
      targetDb.partyTransactions,
      targetDb.counters,
      targetDb.auditLogs,
    ],
    async () => {
      const existing = await targetDb.returns.where('idempotencyKey').equals(idempotencyKey).first()
      if (existing) return existing

      const invoice = await targetDb.purchaseInvoices.get(input.originalInvoiceId)
      if (!invoice) throw new Error('فاتورة الشراء الأصلية غير موجودة.')
      if (invoice.status === 'cancelled') throw new Error('لا يمكن عمل مرتجع لفاتورة ملغية.')

      const invItems = await targetDb.purchaseInvoiceItems.where('invoiceId').equals(invoice.id).toArray()
      const returnNumber = await nextDocumentNumber(targetDb, 'PRT')
      const returnId = generateId()
      const now = new Date().toISOString()
      const dateStr = input.date || todayISO()

      let totalAmountDec = d(0)
      const docItems: ReturnDocument['items'] = []

      for (const req of activeLines) {
        const invItem = invItems.find((x) => x.id === req.invoiceItemId)
        if (!invItem) throw new Error('بند الفاتورة غير موجود.')

        const returnQty = roundQty(req.returnQtyBase)
        const maxReturnable = subQty(invItem.qtyBase, invItem.returnedQtyBase)
        if (returnQty > maxReturnable) {
          throw new Error(`الكمية المرتجعة للصنف "${invItem.productName}" أكبر من المشتراة المتبقية (${maxReturnable}).`)
        }

        const batch = await targetDb.batches.get(invItem.batchId)
        if (!batch || batch.remainingQtyBase < returnQty) {
          throw new Error(
            `الرصيد المتاح حالياً في التشغيلة "${invItem.batchNumber}" هو ${batch?.remainingQtyBase ?? 0} فقط.`
          )
        }

        const lineAmount = roundMoney(d(invItem.effectiveUnitCostBase).times(d(returnQty)))
        await targetDb.batches.update(batch.id, {
          remainingQtyBase: subQty(batch.remainingQtyBase, returnQty),
        })
        await targetDb.stockMovements.add({
          id: generateId(),
          productId: invItem.productId,
          batchId: batch.id,
          movementType: 'purchase_return',
          qtyChangeBase: -returnQty,
          unitCostBase: invItem.effectiveUnitCostBase,
          referenceType: 'purchase_return',
          referenceId: returnId,
          referenceNumber: returnNumber,
          reason: `مرتجع شراء من فاتورة ${invoice.invoiceNumber}: ${cleanReason}`,
          notes: '',
          date: dateStr,
          createdAt: now,
        })

        await targetDb.purchaseInvoiceItems.update(invItem.id, {
          returnedQtyBase: addQty(invItem.returnedQtyBase, returnQty),
        })

        totalAmountDec = totalAmountDec.plus(d(lineAmount))
        docItems.push({
          invoiceItemId: invItem.id,
          productId: invItem.productId,
          productName: invItem.productName,
          qtyBase: returnQty,
          unitPriceBase: invItem.effectiveUnitCostBase,
          amount: lineAmount,
          unitCostBase: invItem.effectiveUnitCostBase,
          cogs: lineAmount,
          batchId: batch.id,
          batchNumber: batch.batchNumber,
        })
      }

      const totalAmount = roundMoney(totalAmountDec)
      let cashReceived = 0
      let accountAmount = 0
      if (input.refundMethod === 'cash') {
        cashReceived = totalAmount
      } else if (input.refundMethod === 'account') {
        accountAmount = totalAmount
      } else {
        cashReceived = roundMoney(input.cashReceivedAmount ?? 0)
        assertNonNegative(cashReceived, 'المبلغ المسترد نقداً غير صالح.')
        if (cashReceived > totalAmount) throw new Error('المبلغ المسترد أكبر من قيمة المرتجع.')
        accountAmount = subMoney(totalAmount, cashReceived)
      }

      if (cashReceived > 0) {
        const cashNum = await nextDocumentNumber(targetDb, 'CSH')
        await targetDb.cashTransactions.add({
          id: generateId(),
          transactionNumber: cashNum,
          date: dateStr,
          type: 'purchase_return_receipt',
          direction: 'in',
          amount: cashReceived,
          paymentMethod: input.paidChannel,
          referenceType: 'purchase_return',
          referenceId: returnId,
          referenceNumber: returnNumber,
          partyType: 'supplier',
          partyId: invoice.supplierId,
          partyName: invoice.supplierName,
          categoryId: null,
          description: `استرداد نقدي لمرتجع شراء ${returnNumber} (فاتورة ${invoice.invoiceNumber})`,
          notes: cleanReason,
          isReversed: false,
          reversalOfId: null,
          createdAt: now,
        })
      }

      if (accountAmount > 0) {
        await targetDb.partyTransactions.add({
          id: generateId(),
          partyType: 'supplier',
          partyId: invoice.supplierId,
          date: dateStr,
          type: 'return',
          debit: accountAmount,
          credit: 0,
          balanceImpact: -accountAmount,
          referenceType: 'purchase_return',
          referenceId: returnId,
          referenceNumber: returnNumber,
          description: `مرتجع شراء ${returnNumber} مخصوم من مستحقات المورد`,
          createdAt: now,
        })
      }

      const updatedItems = await targetDb.purchaseInvoiceItems.where('invoiceId').equals(invoice.id).toArray()
      const allReturned = updatedItems.every((x) => x.returnedQtyBase >= x.qtyBase - 0.0001)
      await targetDb.purchaseInvoices.update(invoice.id, {
        status: allReturned ? 'returned' : 'partial_return',
        returnedAmount: addMoney(invoice.returnedAmount, totalAmount),
        updatedAt: now,
      })

      const doc: ReturnDocument = {
        id: returnId,
        returnNumber,
        kind: 'purchase_return',
        originalInvoiceId: invoice.id,
        originalInvoiceNumber: invoice.invoiceNumber,
        partyType: 'supplier',
        partyId: invoice.supplierId,
        partyName: invoice.supplierName,
        date: dateStr,
        totalAmount,
        refundMethod: input.refundMethod,
        paidAmount: cashReceived,
        paidChannel: input.paidChannel,
        accountAmount,
        totalCogs: totalAmount,
        reason: cleanReason,
        items: docItems,
        idempotencyKey,
        createdAt: now,
      }
      await targetDb.returns.add(doc)

      await addAuditLog(targetDb, {
        action: 'PURCHASE_RETURN_POSTED',
        entityType: 'return',
        entityId: returnId,
        entityRef: returnNumber,
        summary: `تسجيل مرتجع شراء ${returnNumber} للمورد ${invoice.supplierName} بمبلغ ${totalAmount} ج.م`,
      })

      return doc
    }
  )
}
