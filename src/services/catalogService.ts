import { db, type AlamAlZiraaDB } from '../db/database'
import type { Category, Product, ProductType, ProductUnit } from '../types/models'
import { generateId, roundCost, roundMoney, roundQty } from '../utils/math'
import { addAuditLog, assertNonNegative, assertPositive, nextDocumentNumber } from './helpers'

export interface UnitInput {
  id?: string
  unitName: string
  factorToBase: number
  salePrice?: number | null
  barcode?: string
  isBase?: boolean
}

export interface ProductInput {
  code?: string
  barcode?: string
  name: string
  categoryId: string
  manufacturer?: string
  activeIngredient?: string
  concentration?: string
  productType: ProductType
  baseUnit: string
  packageSize?: string
  purchasePrice: number
  salePrice: number
  lowStockThreshold: number
  notes?: string
  imageDataUrl?: string
  additionalUnits?: UnitInput[]
  openingStock?: {
    qty: number
    unitName?: string
    unitCostBase?: number
    batchNumber?: string
    productionDate?: string
    expiryDate?: string
  }
}

export async function createCategory(name: string, description = '', targetDb: AlamAlZiraaDB = db): Promise<Category> {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('اسم التصنيف مطلوب.')
  const existing = await targetDb.categories.where('name').equals(trimmed).first()
  if (existing) throw new Error('هذا التصنيف موجود بالفعل.')
  const cat: Category = {
    id: generateId(),
    name: trimmed,
    description: description.trim(),
    createdAt: new Date().toISOString(),
  }
  await targetDb.categories.add(cat)
  return cat
}

function validateAndNormalizeUnits(baseUnit: string, additionalUnits: UnitInput[] = []): Array<{ unitName: string; factorToBase: number; salePrice: number | null; barcode: string; isBase: boolean }> {
  const cleanBase = baseUnit.trim()
  if (!cleanBase) throw new Error('وحدة القياس الأساسية مطلوبة.')

  const seenNames = new Set<string>([cleanBase.toLowerCase()])
  const result: Array<{ unitName: string; factorToBase: number; salePrice: number | null; barcode: string; isBase: boolean }> = [
    { unitName: cleanBase, factorToBase: 1, salePrice: null, barcode: '', isBase: true },
  ]

  for (const u of additionalUnits) {
    const unitName = u.unitName.trim()
    if (!unitName) continue
    if (seenNames.has(unitName.toLowerCase())) {
      throw new Error(`تم تكرار اسم الوحدة "${unitName}". يجب أن تكون كل وحدة فريدة للصنف.`)
    }
    const factor = roundQty(u.factorToBase)
    assertPositive(factor, `معامل التحويل للوحدة "${unitName}" يجب أن يكون أكبر من الصفر.`)
    if (Math.abs(factor - 1) < 0.000001 && !u.isBase) {
      throw new Error(`معامل التحويل للوحدة الإضافية "${unitName}" لا يمكن أن يساوي 1 (نفس الوحدة الأساسية).`)
    }
    if (u.salePrice != null && u.salePrice !== undefined) {
      assertNonNegative(u.salePrice, `سعر البيع للوحدة "${unitName}" غير صالح.`)
    }
    seenNames.add(unitName.toLowerCase())
    result.push({
      unitName,
      factorToBase: factor,
      salePrice: u.salePrice != null && Number.isFinite(u.salePrice) ? roundMoney(u.salePrice) : null,
      barcode: (u.barcode ?? '').trim(),
      isBase: false,
    })
  }

  return result
}

export async function createProduct(input: ProductInput, targetDb: AlamAlZiraaDB = db): Promise<Product> {
  const name = input.name.trim()
  if (!name) throw new Error('اسم الصنف مطلوب.')
  const baseUnit = input.baseUnit.trim()
  if (!baseUnit) throw new Error('وحدة القياس الأساسية مطلوبة.')
  assertNonNegative(input.purchasePrice, 'سعر الشراء يجب أن يكون صفراً أو أكبر.')
  assertNonNegative(input.salePrice, 'سعر البيع يجب أن يكون صفراً أو أكبر.')
  assertNonNegative(input.lowStockThreshold, 'حد التنبيه يجب أن يكون صفراً أو أكبر.')

  const normalizedUnits = validateAndNormalizeUnits(baseUnit, input.additionalUnits)

  return targetDb.transaction(
    'rw',
    [targetDb.products, targetDb.productUnits, targetDb.batches, targetDb.stockMovements, targetDb.counters, targetDb.auditLogs],
    async () => {
      const code = (input.code?.trim() || (await nextDocumentNumber(targetDb, 'PRD'))).toUpperCase()
      const duplicateCode = await targetDb.products.where('code').equals(code).first()
      if (duplicateCode) {
        throw new Error(`كود الصنف "${code}" مستخدم بالفعل لصنف آخر.`)
      }

      const barcode = (input.barcode ?? '').trim()
      if (barcode) {
        const dupBarcode = await targetDb.products.where('barcode').equals(barcode).first()
        if (dupBarcode) {
          throw new Error(`الباركود "${barcode}" مسجل بالفعل للصنف "${dupBarcode.name}".`)
        }
      }

      const now = new Date().toISOString()
      const product: Product = {
        id: generateId(),
        code,
        barcode,
        name,
        categoryId: input.categoryId,
        manufacturer: (input.manufacturer ?? '').trim(),
        activeIngredient: (input.activeIngredient ?? '').trim(),
        concentration: (input.concentration ?? '').trim(),
        productType: input.productType,
        baseUnit,
        packageSize: (input.packageSize ?? '').trim(),
        purchasePrice: roundCost(input.purchasePrice),
        salePrice: roundMoney(input.salePrice),
        lowStockThreshold: roundQty(input.lowStockThreshold),
        notes: (input.notes ?? '').trim(),
        imageDataUrl: input.imageDataUrl ?? '',
        isActive: true,
        createdAt: now,
        updatedAt: now,
      }

      await targetDb.products.add(product)

      const unitRecords: ProductUnit[] = normalizedUnits.map((u) => ({
        id: generateId(),
        productId: product.id,
        unitName: u.unitName,
        factorToBase: u.factorToBase,
        salePrice: u.salePrice,
        barcode: u.barcode,
        isBase: u.isBase,
      }))
      await targetDb.productUnits.bulkAdd(unitRecords)

      // Optional documented opening stock movement (never silently injected!)
      if (input.openingStock && input.openingStock.qty > 0) {
        const selectedUnit = unitRecords.find((u) => u.unitName === input.openingStock?.unitName) ?? unitRecords[0]
        const qtyBase = roundQty(input.openingStock.qty * selectedUnit.factorToBase)
        assertPositive(qtyBase, 'الكمية الافتتاحية يجب أن تكون أكبر من الصفر.')
        const unitCostBase = roundCost(
          input.openingStock.unitCostBase !== undefined ? input.openingStock.unitCostBase : product.purchasePrice
        )
        assertNonNegative(unitCostBase, 'تكلفة الوحدة الافتتاحية غير صالحة.')

        const batchId = generateId()
        const batchNumber = (input.openingStock.batchNumber ?? '').trim() || `OP-${product.code}`
        const dateStr = now.slice(0, 10)

        await targetDb.batches.add({
          id: batchId,
          productId: product.id,
          batchNumber,
          productionDate: (input.openingStock.productionDate ?? '').trim(),
          expiryDate: (input.openingStock.expiryDate ?? '').trim(),
          initialQtyBase: qtyBase,
          remainingQtyBase: qtyBase,
          unitCostBase,
          supplierId: null,
          purchaseInvoiceId: null,
          createdAt: now,
        })

        await targetDb.stockMovements.add({
          id: generateId(),
          productId: product.id,
          batchId,
          movementType: 'opening',
          qtyChangeBase: qtyBase,
          unitCostBase,
          referenceType: 'opening',
          referenceId: product.id,
          referenceNumber: `OP-${product.code}`,
          reason: 'رصيد افتتاحي عند إضافة الصنف',
          notes: '',
          date: dateStr,
          createdAt: now,
        })
      }

      await addAuditLog(targetDb, {
        action: 'PRODUCT_CREATED',
        entityType: 'product',
        entityId: product.id,
        entityRef: product.code,
        summary: `إضافة صنف جديد: ${product.name}`,
        details: { baseUnit: product.baseUnit, purchasePrice: product.purchasePrice, salePrice: product.salePrice },
      })

      return product
    }
  )
}

export async function updateProduct(
  productId: string,
  input: Omit<ProductInput, 'openingStock'>,
  targetDb: AlamAlZiraaDB = db
): Promise<Product> {
  const name = input.name.trim()
  if (!name) throw new Error('اسم الصنف مطلوب.')
  const baseUnit = input.baseUnit.trim()
  if (!baseUnit) throw new Error('وحدة القياس الأساسية مطلوبة.')
  assertNonNegative(input.purchasePrice, 'سعر الشراء غير صالح.')
  assertNonNegative(input.salePrice, 'سعر البيع غير صالح.')
  assertNonNegative(input.lowStockThreshold, 'حد التنبيه غير صالح.')

  const normalizedUnits = validateAndNormalizeUnits(baseUnit, input.additionalUnits)

  return targetDb.transaction('rw', [targetDb.products, targetDb.productUnits, targetDb.auditLogs], async () => {
    const existing = await targetDb.products.get(productId)
    if (!existing) throw new Error('الصنف غير موجود.')

    const code = (input.code?.trim() || existing.code).toUpperCase()
    if (code !== existing.code) {
      const dup = await targetDb.products.where('code').equals(code).first()
      if (dup && dup.id !== productId) throw new Error(`كود الصنف "${code}" مستخدم بالفعل.`)
    }

    const barcode = (input.barcode ?? '').trim()
    if (barcode && barcode !== existing.barcode) {
      const dupBarcode = await targetDb.products.where('barcode').equals(barcode).first()
      if (dupBarcode && dupBarcode.id !== productId) {
        throw new Error(`الباركود "${barcode}" مسجل بالفعل لصنف آخر.`)
      }
    }

    const updated: Product = {
      ...existing,
      code,
      barcode,
      name,
      categoryId: input.categoryId,
      manufacturer: (input.manufacturer ?? '').trim(),
      activeIngredient: (input.activeIngredient ?? '').trim(),
      concentration: (input.concentration ?? '').trim(),
      productType: input.productType,
      baseUnit,
      packageSize: (input.packageSize ?? '').trim(),
      purchasePrice: roundCost(input.purchasePrice),
      salePrice: roundMoney(input.salePrice),
      lowStockThreshold: roundQty(input.lowStockThreshold),
      notes: (input.notes ?? '').trim(),
      imageDataUrl: input.imageDataUrl ?? existing.imageDataUrl,
      updatedAt: new Date().toISOString(),
    }

    await targetDb.products.put(updated)

    // Replace unit conversions safely
    await targetDb.productUnits.where('productId').equals(productId).delete()
    await targetDb.productUnits.bulkAdd(
      normalizedUnits.map((u) => ({
        id: generateId(),
        productId,
        unitName: u.unitName,
        factorToBase: u.factorToBase,
        salePrice: u.salePrice,
        barcode: u.barcode,
        isBase: u.isBase,
      }))
    )

    await addAuditLog(targetDb, {
      action: 'PRODUCT_UPDATED',
      entityType: 'product',
      entityId: productId,
      entityRef: updated.code,
      summary: `تعديل بيانات الصنف: ${updated.name}`,
    })

    return updated
  })
}

export async function toggleProductActive(productId: string, isActive: boolean, targetDb: AlamAlZiraaDB = db): Promise<void> {
  await targetDb.transaction('rw', [targetDb.products, targetDb.auditLogs], async () => {
    const existing = await targetDb.products.get(productId)
    if (!existing) throw new Error('الصنف غير موجود.')
    await targetDb.products.update(productId, { isActive, updatedAt: new Date().toISOString() })
    await addAuditLog(targetDb, {
      action: isActive ? 'PRODUCT_ACTIVATED' : 'PRODUCT_ARCHIVED',
      entityType: 'product',
      entityId: productId,
      entityRef: existing.code,
      summary: `${isActive ? 'تفعيل' : 'أرشفة'} الصنف: ${existing.name}`,
    })
  })
}

export async function getProductUnits(productId: string, targetDb: AlamAlZiraaDB = db): Promise<ProductUnit[]> {
  const units = await targetDb.productUnits.where('productId').equals(productId).toArray()
  return units.sort((a, b) => (a.isBase ? -1 : b.isBase ? 1 : a.factorToBase - b.factorToBase))
}
