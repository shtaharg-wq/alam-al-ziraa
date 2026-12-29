import { db, type AlamAlZiraaDB } from '../db/database'
import type { Batch, BatchAllocation, StockCount, StockCountItem } from '../types/models'
import { todayISO } from '../utils/dates'
import { addQty, d, generateId, roundCost, roundMoney, roundQty, subQty } from '../utils/math'
import { addAuditLog, assertNonNegative, assertPositive, nextDocumentNumber } from './helpers'

/**
 * Sorts batches using FEFO (First Expired, First Out):
 * 1. Batches with expiry dates come first, ordered earliest expiry -> latest expiry.
 * 2. Batches without expiry dates follow, ordered oldest createdAt -> newest.
 */
export function sortBatchesFEFO(batches: Batch[]): Batch[] {
  return [...batches].sort((a, b) => {
    const aHasExp = Boolean(a.expiryDate && a.expiryDate.trim())
    const bHasExp = Boolean(b.expiryDate && b.expiryDate.trim())
    if (aHasExp && bHasExp) {
      const cmp = a.expiryDate.localeCompare(b.expiryDate)
      if (cmp !== 0) return cmp
    } else if (aHasExp && !bHasExp) {
      return -1
    } else if (!aHasExp && bHasExp) {
      return 1
    }
    return a.createdAt.localeCompare(b.createdAt)
  })
}

export async function getProductStockMap(targetDb: AlamAlZiraaDB = db): Promise<Map<string, number>> {
  const batches = await targetDb.batches.toArray()
  const map = new Map<string, number>()
  for (const b of batches) {
    const prev = map.get(b.productId) ?? 0
    map.set(b.productId, addQty(prev, b.remainingQtyBase))
  }
  return map
}

export async function getProductStock(productId: string, targetDb: AlamAlZiraaDB = db): Promise<number> {
  const batches = await targetDb.batches.where('productId').equals(productId).toArray()
  return batches.reduce((sum, b) => addQty(sum, b.remainingQtyBase), 0)
}

export async function getAvailableBatchesFEFO(productId: string, targetDb: AlamAlZiraaDB = db): Promise<Batch[]> {
  const batches = await targetDb.batches.where('productId').equals(productId).toArray()
  return sortBatchesFEFO(batches.filter((b) => b.remainingQtyBase > 0))
}

/**
 * Computes how a requested base quantity should be allocated across batches (FEFO).
 * Must be invoked inside a Dexie transaction when mutating stock.
 */
export async function allocateBatchesFEFO(
  targetDb: AlamAlZiraaDB,
  productId: string,
  requiredQtyBase: number,
  options: {
    preferredBatchId?: string
    allowNegativeOverride?: boolean
    fallbackUnitCostBase?: number
  } = {}
): Promise<{ allocations: BatchAllocation[]; shortageQtyBase: number; totalCogs: number }> {
  const qtyNeeded = roundQty(requiredQtyBase)
  assertPositive(qtyNeeded, 'الكمية المطلوبة يجب أن تكون أكبر من الصفر.')

  const allBatches = await targetDb.batches.where('productId').equals(productId).toArray()
  const positiveBatches = sortBatchesFEFO(allBatches.filter((b) => b.remainingQtyBase > 0))

  // Move preferred batch to front if explicitly chosen by cashier
  if (options.preferredBatchId) {
    const idx = positiveBatches.findIndex((b) => b.id === options.preferredBatchId)
    if (idx > 0) {
      const [chosen] = positiveBatches.splice(idx, 1)
      positiveBatches.unshift(chosen)
    }
  }

  const allocations: BatchAllocation[] = []
  let remaining = qtyNeeded
  let totalCogsDec = d(0)

  for (const batch of positiveBatches) {
    if (remaining <= 0) break
    const take = roundQty(Math.min(batch.remainingQtyBase, remaining))
    if (take <= 0) continue

    allocations.push({
      batchId: batch.id,
      batchNumber: batch.batchNumber,
      expiryDate: batch.expiryDate,
      qtyBase: take,
      unitCostBase: batch.unitCostBase,
    })
    totalCogsDec = totalCogsDec.plus(d(take).times(d(batch.unitCostBase)))
    remaining = subQty(remaining, take)
  }

  if (remaining > 0) {
    if (!options.allowNegativeOverride) {
      const available = subQty(qtyNeeded, remaining)
      throw new Error(`الرصيد المتاح غير كافٍ. المتاح حالياً: ${available} والمطلوب: ${qtyNeeded}.`)
    }
    // Admin explicitly allowed negative override — create a clearly flagged virtual shortage batch
    const shortageBatchId = generateId()
    const now = new Date().toISOString()
    const fallbackCost = roundCost(options.fallbackUnitCostBase ?? 0)
    await targetDb.batches.add({
      id: shortageBatchId,
      productId,
      batchNumber: `SHORT-${now.slice(2, 10).replace(/-/g, '')}`,
      productionDate: '',
      expiryDate: '',
      initialQtyBase: 0,
      remainingQtyBase: 0, // Movement will decrement to negative for audit transparency
      unitCostBase: fallbackCost,
      supplierId: null,
      purchaseInvoiceId: null,
      isVirtualShortage: true,
      createdAt: now,
    })
    allocations.push({
      batchId: shortageBatchId,
      batchNumber: `SHORT-${now.slice(2, 10).replace(/-/g, '')}`,
      expiryDate: '',
      qtyBase: remaining,
      unitCostBase: fallbackCost,
    })
    totalCogsDec = totalCogsDec.plus(d(remaining).times(d(fallbackCost)))
  }

  return {
    allocations,
    shortageQtyBase: remaining,
    totalCogs: roundMoney(totalCogsDec),
  }
}

/**
 * Documented manual stock adjustment (in or out) with mandatory reason.
 * Never mutates product balance directly.
 */
export async function recordManualStockAdjustment(
  input: {
    productId: string
    direction: 'in' | 'out'
    qtyBase: number
    batchId?: string
    batchNumber?: string
    productionDate?: string
    expiryDate?: string
    unitCostBase?: number
    reason: string
    notes?: string
    date?: string
  },
  targetDb: AlamAlZiraaDB = db
): Promise<string> {
  const qty = roundQty(input.qtyBase)
  assertPositive(qty, 'الكمية يجب أن تكون أكبر من الصفر.')
  const reason = input.reason.trim()
  if (!reason) throw new Error('يجب إدخال سبب التسوية المخزنية.')

  return targetDb.transaction(
    'rw',
    [targetDb.products, targetDb.batches, targetDb.stockMovements, targetDb.counters, targetDb.auditLogs],
    async () => {
      const product = await targetDb.products.get(input.productId)
      if (!product) throw new Error('الصنف غير موجود.')

      const refNum = await nextDocumentNumber(targetDb, 'ADJ')
      const now = new Date().toISOString()
      const dateStr = input.date || todayISO()

      if (input.direction === 'in') {
        let targetBatchId = input.batchId
        let unitCost = roundCost(input.unitCostBase ?? product.purchasePrice)
        assertNonNegative(unitCost, 'التكلفة غير صالحة.')

        if (targetBatchId) {
          const existing = await targetDb.batches.get(targetBatchId)
          if (!existing || existing.productId !== product.id) throw new Error('التشغيلة المحددة غير صالحة.')
          unitCost = existing.unitCostBase
          await targetDb.batches.update(targetBatchId, {
            remainingQtyBase: addQty(existing.remainingQtyBase, qty),
          })
        } else {
          targetBatchId = generateId()
          await targetDb.batches.add({
            id: targetBatchId,
            productId: product.id,
            batchNumber: (input.batchNumber ?? '').trim() || refNum,
            productionDate: (input.productionDate ?? '').trim(),
            expiryDate: (input.expiryDate ?? '').trim(),
            initialQtyBase: qty,
            remainingQtyBase: qty,
            unitCostBase: unitCost,
            supplierId: null,
            purchaseInvoiceId: null,
            createdAt: now,
          })
        }

        await targetDb.stockMovements.add({
          id: generateId(),
          productId: product.id,
          batchId: targetBatchId,
          movementType: 'adjustment_in',
          qtyChangeBase: qty,
          unitCostBase: unitCost,
          referenceType: 'manual_adjustment',
          referenceId: refNum,
          referenceNumber: refNum,
          reason,
          notes: (input.notes ?? '').trim(),
          date: dateStr,
          createdAt: now,
        })
      } else {
        if (!input.batchId) {
          const { allocations } = await allocateBatchesFEFO(targetDb, product.id, qty, {
            allowNegativeOverride: false,
            fallbackUnitCostBase: product.purchasePrice,
          })
          for (const alloc of allocations) {
            const batch = await targetDb.batches.get(alloc.batchId)
            if (!batch) throw new Error('التشغيلة غير موجودة.')
            await targetDb.batches.update(batch.id, {
              remainingQtyBase: subQty(batch.remainingQtyBase, alloc.qtyBase),
            })
            await targetDb.stockMovements.add({
              id: generateId(),
              productId: product.id,
              batchId: batch.id,
              movementType: 'adjustment_out',
              qtyChangeBase: -alloc.qtyBase,
              unitCostBase: alloc.unitCostBase,
              referenceType: 'manual_adjustment',
              referenceId: refNum,
              referenceNumber: refNum,
              reason,
              notes: (input.notes ?? '').trim(),
              date: dateStr,
              createdAt: now,
            })
          }
        } else {
          const batch = await targetDb.batches.get(input.batchId)
          if (!batch || batch.productId !== product.id) throw new Error('التشغيلة المحددة غير صالحة.')
          if (batch.remainingQtyBase < qty) {
            throw new Error(`الرصيد المتاح في التشغيلة "${batch.batchNumber}" هو ${batch.remainingQtyBase} فقط.`)
          }
          await targetDb.batches.update(batch.id, {
            remainingQtyBase: subQty(batch.remainingQtyBase, qty),
          })
          await targetDb.stockMovements.add({
            id: generateId(),
            productId: product.id,
            batchId: batch.id,
            movementType: 'adjustment_out',
            qtyChangeBase: -qty,
            unitCostBase: batch.unitCostBase,
            referenceType: 'manual_adjustment',
            referenceId: refNum,
            referenceNumber: refNum,
            reason,
            notes: (input.notes ?? '').trim(),
            date: dateStr,
            createdAt: now,
          })
        }
      }

      await addAuditLog(targetDb, {
        action: input.direction === 'in' ? 'STOCK_ADJUST_IN' : 'STOCK_ADJUST_OUT',
        entityType: 'product',
        entityId: product.id,
        entityRef: refNum,
        summary: `تسوية مخزنية (${input.direction === 'in' ? 'زيادة' : 'عجز'}) للصنف ${product.name}: ${qty} ${product.baseUnit} - السبب: ${reason}`,
      })

      return refNum
    }
  )
}

/**
 * Posts a physical inventory count (الجرد الفعلي) and records documented variance movements.
 */
export async function postStockCount(
  input: {
    date?: string
    notes?: string
    entries: Array<{
      batchId: string
      countedQtyBase: number
      reason: string
    }>
  },
  targetDb: AlamAlZiraaDB = db
): Promise<StockCount> {
  if (!input.entries.length) throw new Error('يجب إدخال صنف واحد على الأقل في الجرد.')

  return targetDb.transaction(
    'rw',
    [targetDb.products, targetDb.batches, targetDb.stockMovements, targetDb.stockCounts, targetDb.counters, targetDb.auditLogs],
    async () => {
      const countNumber = await nextDocumentNumber(targetDb, 'CNT')
      const countId = generateId()
      const now = new Date().toISOString()
      const dateStr = input.date || todayISO()

      const items: StockCountItem[] = []
      let totalVarianceDec = d(0)

      for (const entry of input.entries) {
        assertNonNegative(entry.countedQtyBase, 'الكمية المعدودة لا يمكن أن تكون سالبة.')
        const batch = await targetDb.batches.get(entry.batchId)
        if (!batch) throw new Error('التشغيلة غير موجودة.')
        const product = await targetDb.products.get(batch.productId)
        if (!product) throw new Error('الصنف غير موجود.')

        const systemQty = roundQty(batch.remainingQtyBase)
        const countedQty = roundQty(entry.countedQtyBase)
        const diff = subQty(countedQty, systemQty)
        const reason = entry.reason.trim() || (diff === 0 ? 'مطابق للجرد الفعلي' : 'تسوية جرد فعلي')

        if (diff !== 0) {
          if (!entry.reason.trim()) {
            throw new Error(`يجب تحديد سبب الفرق للصنف "${product.name}" (تشغيلة: ${batch.batchNumber}).`)
          }
          await targetDb.batches.update(batch.id, { remainingQtyBase: countedQty })
          await targetDb.stockMovements.add({
            id: generateId(),
            productId: product.id,
            batchId: batch.id,
            movementType: diff > 0 ? 'adjustment_in' : 'adjustment_out',
            qtyChangeBase: diff,
            unitCostBase: batch.unitCostBase,
            referenceType: 'stock_count',
            referenceId: countId,
            referenceNumber: countNumber,
            reason,
            notes: (input.notes ?? '').trim(),
            date: dateStr,
            createdAt: now,
          })
        }

        const varianceValue = roundMoney(d(diff).times(d(batch.unitCostBase)))
        totalVarianceDec = totalVarianceDec.plus(d(varianceValue))

        items.push({
          productId: product.id,
          productName: product.name,
          batchId: batch.id,
          batchNumber: batch.batchNumber,
          systemQtyBase: systemQty,
          countedQtyBase: countedQty,
          diffQtyBase: diff,
          unitCostBase: batch.unitCostBase,
          varianceValue,
          reason,
        })
      }

      const stockCount: StockCount = {
        id: countId,
        countNumber,
        date: dateStr,
        notes: (input.notes ?? '').trim(),
        items,
        totalVarianceValue: roundMoney(totalVarianceDec),
        createdAt: now,
      }

      await targetDb.stockCounts.add(stockCount)

      await addAuditLog(targetDb, {
        action: 'STOCK_COUNT_POSTED',
        entityType: 'stock_count',
        entityId: countId,
        entityRef: countNumber,
        summary: `اعتماد جرد فعلي رقم ${countNumber} (${items.length} تشغيلة) - قيمة الفروقات: ${stockCount.totalVarianceValue} ج.م`,
      })

      return stockCount
    }
  )
}
