import { db, type AlamAlZiraaDB } from '../db/database'
import type {
  PaidChannel,
  PaymentMethod,
  PaymentStatus,
  ReturnDocument,
  SalesInvoice,
  SalesInvoiceItem,
} from '../types/models'
import { todayISO } from '../utils/dates'
import { addMoney, addQty, d, generateId, mulQty, roundCost, roundMoney, roundQty, subMoney, subQty } from '../utils/math'
import { addAuditLog, assertNonNegative, assertPositive, nextDocumentNumber } from './helpers'
import { allocateBatchesFEFO } from './inventoryService'

export interface SaleLineInput {
  productId: string
  unitName: string
  unitFactor: number
  qty: number
  unitPrice: number
  itemDiscount: number
  preferredBatchId?: string
}

export interface CreateSaleInput {
  date?: string
  customerId?: string | null
  paymentMethod: PaymentMethod
  paidChannel: PaidChannel
  paidAmount: number
  invoiceDiscount: number
  taxRate?: number
  notes?: string
  items: SaleLineInput[]
  allowNegativeStockOverride?: boolean
  idempotencyKey?: string
}

export async function postSalesInvoice(
  input: CreateSaleInput,
  targetDb: AlamAlZiraaDB = db
): Promise<{ invoice: SalesInvoice; items: SalesInvoiceItem[]; alreadyPosted?: boolean }> {
  if (!input.items.length) throw new Error('يجب إضافة صنف واحد على الأقل للفاتورة.')
  assertNonNegative(input.invoiceDiscount, 'الخصم على الفاتورة لا يمكن أن يكون سالباً.')
  assertNonNegative(input.paidAmount, 'المبلغ المدفوع لا يمكن أن يكون سالباً.')

  const idempotencyKey = input.idempotencyKey || generateId()

  return targetDb.transaction(
    'rw',
    [
      targetDb.settings,
      targetDb.products,
      targetDb.batches,
      targetDb.stockMovements,
      targetDb.customers,
      targetDb.salesInvoices,
      targetDb.salesInvoiceItems,
      targetDb.cashTransactions,
      targetDb.partyTransactions,
      targetDb.counters,
      targetDb.auditLogs,
    ],
    async () => {
      // Prevent double posting / double stock deduction
      const existingByKey = await targetDb.salesInvoices.where('idempotencyKey').equals(idempotencyKey).first()
      if (existingByKey) {
        const existingItems = await targetDb.salesInvoiceItems.where('invoiceId').equals(existingByKey.id).toArray()
        return { invoice: existingByKey, items: existingItems, alreadyPosted: true }
      }

      const settings = await targetDb.settings.get('app')
      const taxRate = input.taxRate !== undefined ? input.taxRate : settings?.enableTax ? settings.defaultTaxRate : 0
      assertNonNegative(taxRate, 'نسبة الضريبة غير صالحة.')

      let customerName = 'عميل نقدي'
      let customerId: string | null = input.customerId || null
      if (customerId) {
        const customer = await targetDb.customers.get(customerId)
        if (!customer) throw new Error('العميل المحدد غير موجود.')
        customerName = customer.name
      }

      const invoiceId = generateId()
      const invoiceNumber = await nextDocumentNumber(targetDb, 'SAL')
      const now = new Date().toISOString()
      const dateStr = input.date || todayISO()

      let subtotalDec = d(0)
      let itemDiscountTotalDec = d(0)
      const preparedItems: Array<{
        raw: SaleLineInput
        productName: string
        qtyBase: number
        lineGross: number
        lineNetBeforeInvDisc: number
        allocations: SalesInvoiceItem['batchAllocations']
        lineCogs: number
        shortageQty: number
      }> = []

      for (const line of input.items) {
        assertPositive(line.qty, 'الكمية يجب أن تكون أكبر من الصفر.')
        assertPositive(line.unitFactor, 'معامل الوحدة غير صالح.')
        assertNonNegative(line.unitPrice, 'سعر البيع لا يمكن أن يكون سالباً.')
        assertNonNegative(line.itemDiscount, 'الخصم على الصنف لا يمكن أن يكون سالباً.')

        const product = await targetDb.products.get(line.productId)
        if (!product) throw new Error('أحد الأصناف المختارة غير موجود.')

        const qtyBase = mulQty(line.qty, line.unitFactor)
        const lineGross = roundMoney(d(line.qty).times(d(line.unitPrice)))
        if (line.itemDiscount > lineGross) {
          throw new Error(`خصم الصنف "${product.name}" أكبر من إجمالي قيمة الصنف.`)
        }
        const lineNet = subMoney(lineGross, line.itemDiscount)

        const { allocations, shortageQtyBase, totalCogs } = await allocateBatchesFEFO(targetDb, product.id, qtyBase, {
          preferredBatchId: line.preferredBatchId,
          allowNegativeOverride: Boolean(input.allowNegativeStockOverride && settings?.allowNegativeStockOverride !== false),
          fallbackUnitCostBase: product.purchasePrice,
        })

        // Deduct from batches atomically right inside the transaction so two lines of the same product share remaining stock accurately!
        for (const alloc of allocations) {
          const batch = await targetDb.batches.get(alloc.batchId)
          if (!batch) throw new Error('حدث خطأ: التشغيلة غير موجودة.')
          await targetDb.batches.update(batch.id, {
            remainingQtyBase: subQty(batch.remainingQtyBase, alloc.qtyBase),
          })
          await targetDb.stockMovements.add({
            id: generateId(),
            productId: product.id,
            batchId: batch.id,
            movementType: 'sale',
            qtyChangeBase: -alloc.qtyBase,
            unitCostBase: alloc.unitCostBase,
            referenceType: 'sales_invoice',
            referenceId: invoiceId,
            referenceNumber: invoiceNumber,
            reason: `صرف لفاتورة بيع رقم ${invoiceNumber}`,
            notes: shortageQtyBase > 0 ? 'تجاوز رصيد متاح بإذن إداري' : '',
            date: dateStr,
            createdAt: now,
          })
        }

        subtotalDec = subtotalDec.plus(d(lineGross))
        itemDiscountTotalDec = itemDiscountTotalDec.plus(d(line.itemDiscount))
        preparedItems.push({
          raw: line,
          productName: product.name,
          qtyBase,
          lineGross,
          lineNetBeforeInvDisc: lineNet,
          allocations,
          lineCogs: totalCogs,
          shortageQty: shortageQtyBase,
        })
      }

      const subtotal = roundMoney(subtotalDec)
      const itemDiscountTotal = roundMoney(itemDiscountTotalDec)
      const netBeforeInvoiceDisc = subMoney(subtotal, itemDiscountTotal)
      const invoiceDiscount = roundMoney(input.invoiceDiscount)

      if (invoiceDiscount > netBeforeInvoiceDisc) {
        throw new Error('الخصم على الفاتورة أكبر من صافي قيمة الأصناف.')
      }

      const netAfterAllDiscounts = subMoney(netBeforeInvoiceDisc, invoiceDiscount)
      const taxAmount = taxRate > 0 ? roundMoney(d(netAfterAllDiscounts).times(d(taxRate)).dividedBy(100)) : 0
      const total = addMoney(netAfterAllDiscounts, taxAmount)

      const paidAmount = roundMoney(input.paidAmount)
      if (paidAmount > total) {
        throw new Error('المبلغ المدفوع أكبر من إجمالي الفاتورة.')
      }
      const remainingAmount = subMoney(total, paidAmount)

      if (remainingAmount > 0 && !customerId) {
        throw new Error('يجب اختيار عميل عند البيع الآجل أو الدفع الجزئي لتسجيل المديونية عليه.')
      }

      const paymentStatus: PaymentStatus = remainingAmount === 0 ? 'paid' : paidAmount === 0 ? 'credit' : 'partial'
      const paymentMethod: PaymentMethod =
        paymentStatus === 'credit' ? 'credit' : paymentStatus === 'partial' ? 'mixed' : input.paymentMethod

      // Allocate invoice-level discount proportionally to calculate accurate per-item net profit
      let totalCogsDec = d(0)
      let allocatedInvDiscDec = d(0)
      const invoiceItems: SalesInvoiceItem[] = preparedItems.map((p, idx) => {
        let shareInvDisc = d(0)
        if (invoiceDiscount > 0 && netBeforeInvoiceDisc > 0) {
          if (idx === preparedItems.length - 1) {
            shareInvDisc = d(invoiceDiscount).minus(allocatedInvDiscDec)
          } else {
            shareInvDisc = d(invoiceDiscount)
              .times(d(p.lineNetBeforeInvDisc))
              .dividedBy(d(netBeforeInvoiceDisc))
              .toDecimalPlaces(2)
            allocatedInvDiscDec = allocatedInvDiscDec.plus(shareInvDisc)
          }
        }
        const effectiveLineRevenue = roundMoney(d(p.lineNetBeforeInvDisc).minus(shareInvDisc))
        const lineProfit = subMoney(effectiveLineRevenue, p.lineCogs)
        totalCogsDec = totalCogsDec.plus(d(p.lineCogs))

        return {
          id: generateId(),
          invoiceId,
          productId: p.raw.productId,
          productName: p.productName,
          unitName: p.raw.unitName,
          unitFactor: p.raw.unitFactor,
          qty: roundQty(p.raw.qty),
          qtyBase: p.qtyBase,
          unitPrice: roundMoney(p.raw.unitPrice),
          itemDiscount: roundMoney(p.raw.itemDiscount),
          lineTotal: p.lineNetBeforeInvDisc,
          batchAllocations: p.allocations,
          lineCogs: p.lineCogs,
          lineProfit,
          returnedQtyBase: 0,
        }
      })

      const cogsTotal = roundMoney(totalCogsDec)
      // Gross profit excludes pass-through tax
      const grossProfit = subMoney(netAfterAllDiscounts, cogsTotal)

      const invoice: SalesInvoice = {
        id: invoiceId,
        invoiceNumber,
        date: dateStr,
        customerId,
        customerName,
        paymentMethod,
        paidChannel: input.paidChannel,
        paymentStatus,
        status: 'posted',
        subtotal,
        itemDiscountTotal,
        invoiceDiscount,
        taxRate,
        taxAmount,
        total,
        paidAmount,
        remainingAmount,
        cogsTotal,
        grossProfit,
        returnedAmount: 0,
        returnedCogs: 0,
        notes: (input.notes ?? '').trim(),
        idempotencyKey,
        cancelReason: '',
        cancelledAt: null,
        createdAt: now,
        updatedAt: now,
      }

      await targetDb.salesInvoices.add(invoice)
      await targetDb.salesInvoiceItems.bulkAdd(invoiceItems)

      // Cash register entry if any money was received immediately
      if (paidAmount > 0) {
        const cashNum = await nextDocumentNumber(targetDb, 'CSH')
        await targetDb.cashTransactions.add({
          id: generateId(),
          transactionNumber: cashNum,
          date: dateStr,
          type: 'sale_receipt',
          direction: 'in',
          amount: paidAmount,
          paymentMethod: input.paidChannel,
          referenceType: 'sales_invoice',
          referenceId: invoiceId,
          referenceNumber: invoiceNumber,
          partyType: customerId ? 'customer' : null,
          partyId: customerId,
          partyName: customerName,
          categoryId: null,
          description: `تحصيل فاتورة بيع رقم ${invoiceNumber}`,
          notes: '',
          isReversed: false,
          reversalOfId: null,
          createdAt: now,
        })
      }

      // Customer sub-ledger entries (for full statement auditability)
      if (customerId) {
        await targetDb.partyTransactions.add({
          id: generateId(),
          partyType: 'customer',
          partyId: customerId,
          date: dateStr,
          type: 'invoice',
          debit: total,
          credit: 0,
          balanceImpact: total,
          referenceType: 'sales_invoice',
          referenceId: invoiceId,
          referenceNumber: invoiceNumber,
          description: `فاتورة بيع رقم ${invoiceNumber}`,
          createdAt: now,
        })

        if (paidAmount > 0) {
          await targetDb.partyTransactions.add({
            id: generateId(),
            partyType: 'customer',
            partyId: customerId,
            date: dateStr,
            type: 'payment',
            debit: 0,
            credit: paidAmount,
            balanceImpact: -paidAmount,
            referenceType: 'sales_invoice',
            referenceId: invoiceId,
            referenceNumber: invoiceNumber,
            description: `دفعة مقدمة على فاتورة بيع رقم ${invoiceNumber}`,
            createdAt: now,
          })
        }
      }

      const hadOverride = preparedItems.some((p) => p.shortageQty > 0)
      await addAuditLog(targetDb, {
        action: hadOverride ? 'SALE_POSTED_NEGATIVE_OVERRIDE' : 'SALE_POSTED',
        entityType: 'sales_invoice',
        entityId: invoiceId,
        entityRef: invoiceNumber,
        summary: `اعتماد فاتورة بيع ${invoiceNumber} بمبلغ ${total} ج.م (المدفوع: ${paidAmount} ج.م، الربح: ${grossProfit} ج.م)`,
        details: { customerName, paymentStatus, cogsTotal, hadOverride },
      })

      return { invoice, items: invoiceItems }
    }
  )
}

/**
 * Cancels a posted sales invoice by creating exact reversing entries for stock, cash, and customer ledger.
 * Posted invoices are NEVER deleted.
 */
export async function cancelSalesInvoice(
  invoiceId: string,
  reason: string,
  targetDb: AlamAlZiraaDB = db
): Promise<void> {
  const cleanReason = reason.trim()
  if (!cleanReason) throw new Error('يجب إدخال سبب إلغاء الفاتورة.')

  await targetDb.transaction(
    'rw',
    [
      targetDb.salesInvoices,
      targetDb.salesInvoiceItems,
      targetDb.batches,
      targetDb.stockMovements,
      targetDb.cashTransactions,
      targetDb.partyTransactions,
      targetDb.counters,
      targetDb.auditLogs,
    ],
    async () => {
      const invoice = await targetDb.salesInvoices.get(invoiceId)
      if (!invoice) throw new Error('الفاتورة غير موجودة.')
      if (invoice.status === 'cancelled') throw new Error('هذه الفاتورة ملغية بالفعل.')
      if (invoice.returnedAmount > 0) {
        throw new Error('لا يمكن إلغاء فاتورة تم تسجيل مرتجع عليها بالفعل. يمكنك إرجاع الكمية المتبقية كمرتجع بيع.')
      }

      const items = await targetDb.salesInvoiceItems.where('invoiceId').equals(invoiceId).toArray()
      const now = new Date().toISOString()
      const dateStr = todayISO()

      // Restore exact batch quantities
      for (const item of items) {
        for (const alloc of item.batchAllocations) {
          const batch = await targetDb.batches.get(alloc.batchId)
          if (batch) {
            await targetDb.batches.update(batch.id, {
              remainingQtyBase: addQty(batch.remainingQtyBase, alloc.qtyBase),
            })
          }
          await targetDb.stockMovements.add({
            id: generateId(),
            productId: item.productId,
            batchId: alloc.batchId,
            movementType: 'sale_cancel',
            qtyChangeBase: alloc.qtyBase,
            unitCostBase: alloc.unitCostBase,
            referenceType: 'sales_invoice',
            referenceId: invoiceId,
            referenceNumber: invoice.invoiceNumber,
            reason: `إلغاء فاتورة بيع ${invoice.invoiceNumber}: ${cleanReason}`,
            notes: '',
            date: dateStr,
            createdAt: now,
          })
        }
      }

      // Reverse cash received on invoice creation
      if (invoice.paidAmount > 0) {
        const cashNum = await nextDocumentNumber(targetDb, 'CSH')
        await targetDb.cashTransactions.add({
          id: generateId(),
          transactionNumber: cashNum,
          date: dateStr,
          type: 'sale_cancel_refund',
          direction: 'out',
          amount: invoice.paidAmount,
          paymentMethod: invoice.paidChannel,
          referenceType: 'sales_invoice_cancel',
          referenceId: invoiceId,
          referenceNumber: invoice.invoiceNumber,
          partyType: invoice.customerId ? 'customer' : null,
          partyId: invoice.customerId,
          partyName: invoice.customerName,
          categoryId: null,
          description: `عكس تحصيل إلغاء فاتورة بيع ${invoice.invoiceNumber}: ${cleanReason}`,
          notes: '',
          isReversed: true,
          reversalOfId: invoiceId,
          createdAt: now,
        })
      }

      // Reverse net customer debt impact (total - paidAmount = remainingAmount)
      if (invoice.customerId) {
        await targetDb.partyTransactions.add({
          id: generateId(),
          partyType: 'customer',
          partyId: invoice.customerId,
          date: dateStr,
          type: 'cancel',
          debit: 0,
          credit: invoice.total,
          balanceImpact: -invoice.total,
          referenceType: 'sales_invoice_cancel',
          referenceId: invoiceId,
          referenceNumber: invoice.invoiceNumber,
          description: `عكس فاتورة بيع ملغية ${invoice.invoiceNumber}: ${cleanReason}`,
          createdAt: now,
        })
        if (invoice.paidAmount > 0) {
          await targetDb.partyTransactions.add({
            id: generateId(),
            partyType: 'customer',
            partyId: invoice.customerId,
            date: dateStr,
            type: 'cancel',
            debit: invoice.paidAmount,
            credit: 0,
            balanceImpact: invoice.paidAmount,
            referenceType: 'sales_invoice_cancel',
            referenceId: invoiceId,
            referenceNumber: invoice.invoiceNumber,
            description: `عكس دفعة فاتورة بيع ملغية ${invoice.invoiceNumber}`,
            createdAt: now,
          })
        }
      }

      await targetDb.salesInvoices.update(invoiceId, {
        status: 'cancelled',
        cancelReason: cleanReason,
        cancelledAt: now,
        updatedAt: now,
      })

      await addAuditLog(targetDb, {
        action: 'SALE_CANCELLED',
        entityType: 'sales_invoice',
        entityId: invoiceId,
        entityRef: invoice.invoiceNumber,
        summary: `إلغاء فاتورة بيع ${invoice.invoiceNumber} وعكس الحركات المرتبطة - السبب: ${cleanReason}`,
      })
    }
  )
}

/**
 * Records a sales return (partial or full) linked to the original invoice.
 */
export async function recordSalesReturn(
  input: {
    originalInvoiceId: string
    date?: string
    reason: string
    refundMethod: 'cash' | 'account' | 'partial'
    cashRefundAmount?: number
    paidChannel: PaidChannel
    items: Array<{ invoiceItemId: string; returnQtyBase: number }>
    idempotencyKey?: string
  },
  targetDb: AlamAlZiraaDB = db
): Promise<ReturnDocument> {
  const cleanReason = input.reason.trim()
  if (!cleanReason) throw new Error('يجب إدخال سبب المرتجع.')
  const activeLines = input.items.filter((i) => i.returnQtyBase > 0)
  if (!activeLines.length) throw new Error('يجب تحديد كمية مرتجعة لصنف واحد على الأقل.')

  const idempotencyKey = input.idempotencyKey || generateId()

  return targetDb.transaction(
    'rw',
    [
      targetDb.salesInvoices,
      targetDb.salesInvoiceItems,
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

      const invoice = await targetDb.salesInvoices.get(input.originalInvoiceId)
      if (!invoice) throw new Error('الفاتورة الأصلية غير موجودة.')
      if (invoice.status === 'cancelled') throw new Error('لا يمكن عمل مرتجع لفاتورة ملغية.')

      const invItems = await targetDb.salesInvoiceItems.where('invoiceId').equals(invoice.id).toArray()
      const returnNumber = await nextDocumentNumber(targetDb, 'SRT')
      const returnId = generateId()
      const now = new Date().toISOString()
      const dateStr = input.date || todayISO()

      const netFactor =
        invoice.subtotal - invoice.itemDiscountTotal > 0
          ? d(invoice.total).minus(d(invoice.taxAmount)).dividedBy(d(invoice.subtotal).minus(d(invoice.itemDiscountTotal)))
          : d(1)

      let totalReturnAmountDec = d(0)
      let totalReturnCogsDec = d(0)
      const docItems: ReturnDocument['items'] = []

      for (const req of activeLines) {
        const invItem = invItems.find((x) => x.id === req.invoiceItemId)
        if (!invItem) throw new Error('بند الفاتورة غير موجود.')

        const returnQty = roundQty(req.returnQtyBase)
        const maxReturnable = subQty(invItem.qtyBase, invItem.returnedQtyBase)
        if (returnQty > maxReturnable) {
          throw new Error(`الكمية المرتجعة للصنف "${invItem.productName}" أكبر من المتاح للإرجاع (${maxReturnable}).`)
        }

        // Net revenue per base unit (after item & proportional invoice discount)
        const effectiveUnitRevBase = roundCost(d(invItem.lineTotal).times(netFactor).dividedBy(d(invItem.qtyBase)))
        const lineAmount = roundMoney(d(effectiveUnitRevBase).times(d(returnQty)))

        // Average unit cost from the original batch allocations consumed on this line
        const avgUnitCostBase =
          invItem.qtyBase > 0 ? roundCost(d(invItem.lineCogs).dividedBy(d(invItem.qtyBase))) : 0
        const lineCogs = roundMoney(d(avgUnitCostBase).times(d(returnQty)))

        const primaryAlloc = invItem.batchAllocations[0]
        const targetBatchId = primaryAlloc?.batchId ?? generateId()
        const targetBatch = await targetDb.batches.get(targetBatchId)
        if (targetBatch) {
          await targetDb.batches.update(targetBatchId, {
            remainingQtyBase: addQty(targetBatch.remainingQtyBase, returnQty),
          })
        } else {
          await targetDb.batches.add({
            id: targetBatchId,
            productId: invItem.productId,
            batchNumber: primaryAlloc?.batchNumber || returnNumber,
            productionDate: '',
            expiryDate: primaryAlloc?.expiryDate || '',
            initialQtyBase: returnQty,
            remainingQtyBase: returnQty,
            unitCostBase: avgUnitCostBase,
            supplierId: null,
            purchaseInvoiceId: null,
            createdAt: now,
          })
        }

        await targetDb.stockMovements.add({
          id: generateId(),
          productId: invItem.productId,
          batchId: targetBatchId,
          movementType: 'sale_return',
          qtyChangeBase: returnQty,
          unitCostBase: avgUnitCostBase,
          referenceType: 'sale_return',
          referenceId: returnId,
          referenceNumber: returnNumber,
          reason: `مرتجع بيع من فاتورة ${invoice.invoiceNumber}: ${cleanReason}`,
          notes: '',
          date: dateStr,
          createdAt: now,
        })

        await targetDb.salesInvoiceItems.update(invItem.id, {
          returnedQtyBase: addQty(invItem.returnedQtyBase, returnQty),
        })

        totalReturnAmountDec = totalReturnAmountDec.plus(d(lineAmount))
        totalReturnCogsDec = totalReturnCogsDec.plus(d(lineCogs))
        docItems.push({
          invoiceItemId: invItem.id,
          productId: invItem.productId,
          productName: invItem.productName,
          qtyBase: returnQty,
          unitPriceBase: effectiveUnitRevBase,
          amount: lineAmount,
          unitCostBase: avgUnitCostBase,
          cogs: lineCogs,
          batchId: targetBatchId,
          batchNumber: primaryAlloc?.batchNumber || returnNumber,
        })
      }

      const totalAmount = roundMoney(totalReturnAmountDec)
      const totalCogs = roundMoney(totalReturnCogsDec)

      let cashRefund = 0
      let accountAmount = 0
      if (input.refundMethod === 'cash') {
        cashRefund = totalAmount
      } else if (input.refundMethod === 'account') {
        if (!invoice.customerId) throw new Error('لا يمكن خصم المرتجع من الحساب بدون عميل مسجل بالفاتورة.')
        accountAmount = totalAmount
      } else {
        if (!invoice.customerId) throw new Error('الاسترداد الجزئي يتطلب عميلاً مسجلاً بالفاتورة.')
        cashRefund = roundMoney(input.cashRefundAmount ?? 0)
        assertNonNegative(cashRefund, 'المبلغ المسترد نقداً غير صالح.')
        if (cashRefund > totalAmount) throw new Error('المبلغ المسترد نقداً أكبر من قيمة المرتجع.')
        accountAmount = subMoney(totalAmount, cashRefund)
      }

      if (cashRefund > 0) {
        const cashNum = await nextDocumentNumber(targetDb, 'CSH')
        await targetDb.cashTransactions.add({
          id: generateId(),
          transactionNumber: cashNum,
          date: dateStr,
          type: 'sale_return_refund',
          direction: 'out',
          amount: cashRefund,
          paymentMethod: input.paidChannel,
          referenceType: 'sale_return',
          referenceId: returnId,
          referenceNumber: returnNumber,
          partyType: invoice.customerId ? 'customer' : null,
          partyId: invoice.customerId,
          partyName: invoice.customerName,
          categoryId: null,
          description: `رد نقدي لمرتجع بيع ${returnNumber} (فاتورة ${invoice.invoiceNumber})`,
          notes: cleanReason,
          isReversed: false,
          reversalOfId: null,
          createdAt: now,
        })
      }

      if (accountAmount > 0 && invoice.customerId) {
        await targetDb.partyTransactions.add({
          id: generateId(),
          partyType: 'customer',
          partyId: invoice.customerId,
          date: dateStr,
          type: 'return',
          debit: 0,
          credit: accountAmount,
          balanceImpact: -accountAmount,
          referenceType: 'sale_return',
          referenceId: returnId,
          referenceNumber: returnNumber,
          description: `مرتجع بيع ${returnNumber} مخصوم من الحساب`,
          createdAt: now,
        })
      }

      // Check if entire invoice is now returned
      const updatedItems = await targetDb.salesInvoiceItems.where('invoiceId').equals(invoice.id).toArray()
      const allReturned = updatedItems.every((x) => x.returnedQtyBase >= x.qtyBase - 0.0001)
      await targetDb.salesInvoices.update(invoice.id, {
        status: allReturned ? 'returned' : 'partial_return',
        returnedAmount: addMoney(invoice.returnedAmount, totalAmount),
        returnedCogs: addMoney(invoice.returnedCogs, totalCogs),
        updatedAt: now,
      })

      const doc: ReturnDocument = {
        id: returnId,
        returnNumber,
        kind: 'sale_return',
        originalInvoiceId: invoice.id,
        originalInvoiceNumber: invoice.invoiceNumber,
        partyType: invoice.customerId ? 'customer' : null,
        partyId: invoice.customerId,
        partyName: invoice.customerName,
        date: dateStr,
        totalAmount,
        refundMethod: input.refundMethod,
        paidAmount: cashRefund,
        paidChannel: input.paidChannel,
        accountAmount,
        totalCogs,
        reason: cleanReason,
        items: docItems,
        idempotencyKey,
        createdAt: now,
      }
      await targetDb.returns.add(doc)

      await addAuditLog(targetDb, {
        action: 'SALE_RETURN_POSTED',
        entityType: 'return',
        entityId: returnId,
        entityRef: returnNumber,
        summary: `تسجيل مرتجع بيع ${returnNumber} على فاتورة ${invoice.invoiceNumber} بمبلغ ${totalAmount} ج.م`,
      })

      return doc
    }
  )
}
