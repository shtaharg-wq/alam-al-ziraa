import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { AlamAlZiraaDB, ensureDatabaseInitialized } from '../db/database'
import {
  buildBackupPayload,
  restoreBackupPayload,
  validateBackupJSON,
} from '../services/backupService'
import { createProduct } from '../services/catalogService'
import {
  cancelExpense,
  getCashBalance,
  recordExpense,
  recordManualCashMovement,
} from '../services/cashService'
import { runIntegrityCheck } from '../services/integrityService'
import {
  getAvailableBatchesFEFO,
  getProductStock,
  postStockCount,
  recordManualStockAdjustment,
} from '../services/inventoryService'
import {
  collectFromCustomer,
  createCustomer,
  createSupplier,
  getPartyBalance,
  getPartyStatement,
  paySupplier,
} from '../services/partiesService'
import {
  cancelPurchaseInvoice,
  postPurchaseInvoice,
  recordPurchaseReturn,
} from '../services/purchasesService'
import { generatePeriodReport, getDashboardMetrics } from '../services/reportsService'
import {
  cancelSalesInvoice,
  postSalesInvoice,
  recordSalesReturn,
} from '../services/salesService'
import { addMoney } from '../utils/math'
import { todayISO } from '../utils/dates'

async function createFreshDb(): Promise<AlamAlZiraaDB> {
  const name = `TestDB_${Date.now()}_${Math.random().toString(36).slice(2)}`
  const testDb = new AlamAlZiraaDB(name)
  await ensureDatabaseInitialized(testDb)
  return testDb
}

describe('نظام إدارة عالم الزراعة - اختبارات المحاسبة والمخازن الشاملة', () => {
  let db: AlamAlZiraaDB

  beforeEach(async () => {
    db = await createFreshDb()
  })

  it('1. دقة الحسابات العشرية والعملة والبدء بقاعدة بيانات نظيفة بدون بيانات تجريبية', async () => {
    expect(addMoney(0.1, 0.2)).toBe(0.3)
    expect(await db.products.count()).toBe(0)
    expect(await db.customers.count()).toBe(0)
    expect(await db.salesInvoices.count()).toBe(0)
    expect(await getCashBalance(db)).toBe(0)
    const cats = await db.categories.count()
    expect(cats).toBeGreaterThan(0)
    const integrity = await runIntegrityCheck(db)
    expect(integrity.ok).toBe(true)
  })

  it('2. إضافة صنف متعدد الوحدات ومنع أخطاء التحويل', async () => {
    const cat = (await db.categories.toArray())[0]
    const prod = await createProduct(
      {
        code: 'INS-001',
        name: 'أبامكتين 1.8% مبيد حشري',
        categoryId: cat.id,
        manufacturer: 'سينجنتا',
        activeIngredient: 'أبامكتين',
        concentration: '1.8%',
        productType: 'insecticide',
        baseUnit: 'عبوة 1 لتر',
        purchasePrice: 200,
        salePrice: 260,
        lowStockThreshold: 5,
        additionalUnits: [
          { unitName: 'كرتونة', factorToBase: 12, salePrice: 3000 },
          { unitName: 'نصف لتر', factorToBase: 0.5, salePrice: 135 },
        ],
      },
      db
    )

    expect(prod.code).toBe('INS-001')
    expect(await getProductStock(prod.id, db)).toBe(0)

    // Duplicate unit name must fail
    await expect(
      createProduct(
        {
          name: 'صنف خطأ',
          categoryId: cat.id,
          productType: 'fertilizer',
          baseUnit: 'كيلو',
          purchasePrice: 10,
          salePrice: 15,
          lowStockThreshold: 2,
          additionalUnits: [{ unitName: 'كيلو', factorToBase: 10 }],
        },
        db
      )
    ).rejects.toThrow()

    // Invalid factor 0 must fail
    await expect(
      createProduct(
        {
          name: 'صنف خطأ 2',
          categoryId: cat.id,
          productType: 'fertilizer',
          baseUnit: 'كيلو',
          purchasePrice: 10,
          salePrice: 15,
          lowStockThreshold: 2,
          additionalUnits: [{ unitName: 'شيكارة', factorToBase: 0 }],
        },
        db
      )
    ).rejects.toThrow()
  })

  it('3. دورة شراء كاملة مع توزيع المصروفات الإضافية + تفضيل FEFO في البيع وحساب التكلفة والربح الفعلي', async () => {
    const cat = (await db.categories.toArray())[0]
    const prod = await createProduct(
      {
        code: 'FNG-10',
        name: 'مبيد فطري أزوكسي',
        categoryId: cat.id,
        productType: 'fungicide',
        baseUnit: 'عبوة',
        purchasePrice: 100,
        salePrice: 150,
        lowStockThreshold: 3,
        additionalUnits: [{ unitName: 'كرتونة', factorToBase: 10 }],
      },
      db
    )
    const supplier = await createSupplier({ name: 'شركة الدلتا للكيماويات', phone: '01000000001' }, db)

    // Purchase Batch 1: later expiry (2028-06-01), 10 units @ 100 + extraExpenses 100 => unitCost = 110
    await postPurchaseInvoice(
      {
        supplierId: supplier.id,
        paymentMethod: 'credit',
        paidChannel: 'cash',
        paidAmount: 0,
        discount: 0,
        extraExpenses: 100,
        items: [
          {
            productId: prod.id,
            unitName: 'عبوة',
            unitFactor: 1,
            qty: 10,
            unitCost: 100,
            batchNumber: 'BATCH-LATER',
            expiryDate: '2028-06-01',
          },
        ],
      },
      db
    )

    // Purchase Batch 2: EARLIER expiry (2027-02-01), 5 units @ 120 => unitCost = 120
    await postPurchaseInvoice(
      {
        supplierId: supplier.id,
        paymentMethod: 'cash',
        paidChannel: 'cash',
        paidAmount: 600,
        discount: 0,
        extraExpenses: 0,
        items: [
          {
            productId: prod.id,
            unitName: 'عبوة',
            unitFactor: 1,
            qty: 5,
            unitCost: 120,
            batchNumber: 'BATCH-SOON',
            expiryDate: '2027-02-01',
          },
        ],
      },
      db
    )

    expect(await getProductStock(prod.id, db)).toBe(15)
    expect(await getPartyBalance('supplier', supplier.id, db)).toBe(1100)
    expect(await getCashBalance(db)).toBe(-600)

    // FEFO check: BATCH-SOON must be first
    const fefo = await getAvailableBatchesFEFO(prod.id, db)
    expect(fefo[0].batchNumber).toBe('BATCH-SOON')
    expect(fefo[1].batchNumber).toBe('BATCH-LATER')
    expect(fefo[1].unitCostBase).toBe(110)

    // Sell 7 units @ 150 (no discount) => consumes 5 from BATCH-SOON (@120 = 600) + 2 from BATCH-LATER (@110 = 220) => COGS = 820, Gross Profit = 1050 - 820 = 230
    const saleKey = 'sale-idemp-key-001'
    const saleRes = await postSalesInvoice(
      {
        paymentMethod: 'cash',
        paidChannel: 'cash',
        paidAmount: 1050,
        invoiceDiscount: 0,
        idempotencyKey: saleKey,
        items: [
          {
            productId: prod.id,
            unitName: 'عبوة',
            unitFactor: 1,
            qty: 7,
            unitPrice: 150,
            itemDiscount: 0,
          },
        ],
      },
      db
    )

    expect(saleRes.invoice.total).toBe(1050)
    expect(saleRes.invoice.cogsTotal).toBe(820)
    expect(saleRes.invoice.grossProfit).toBe(230)
    expect(await getProductStock(prod.id, db)).toBe(8)
    expect(await getCashBalance(db)).toBe(450) // -600 + 1050

    // Re-submitting SAME idempotencyKey must NOT deduct stock or record cash twice!
    const duplicate = await postSalesInvoice(
      {
        paymentMethod: 'cash',
        paidChannel: 'cash',
        paidAmount: 1050,
        invoiceDiscount: 0,
        idempotencyKey: saleKey,
        items: [{ productId: prod.id, unitName: 'عبوة', unitFactor: 1, qty: 7, unitPrice: 150, itemDiscount: 0 }],
      },
      db
    )
    expect(duplicate.alreadyPosted).toBe(true)
    expect(await getProductStock(prod.id, db)).toBe(8)
    expect(await getCashBalance(db)).toBe(450)

    const integrity = await runIntegrityCheck(db)
    expect(integrity.ok).toBe(true)
  })

  it('4. البيع الآجل والجزئي وتحصيل العملاء وسداد الموردين والتمييز بين الربح والنقد بالخزنة', async () => {
    const cat = (await db.categories.toArray())[0]
    await recordManualCashMovement(
      { type: 'opening_balance', amount: 10000, paymentMethod: 'cash', description: 'رأس مال البداية' },
      db
    )
    const prod = await createProduct(
      {
        name: 'سماد يوريا 46%',
        categoryId: cat.id,
        productType: 'fertilizer',
        baseUnit: 'شيكارة',
        purchasePrice: 500,
        salePrice: 600,
        lowStockThreshold: 5,
      },
      db
    )
    const supplier = await createSupplier({ name: 'مورد أسمدة', openingBalance: 1000 }, db)
    const customer = await createCustomer({ name: 'مزرعة النور', openingBalance: 500 }, db)

    // Credit purchase of 20 bags @ 500 = 10000 (paid 3000, remaining 7000)
    await postPurchaseInvoice(
      {
        supplierId: supplier.id,
        paymentMethod: 'mixed',
        paidChannel: 'cash',
        paidAmount: 3000,
        discount: 0,
        extraExpenses: 0,
        items: [{ productId: prod.id, unitName: 'شيكارة', unitFactor: 1, qty: 20, unitCost: 500 }],
      },
      db
    )
    expect(await getPartyBalance('supplier', supplier.id, db)).toBe(8000) // 1000 opening + 7000 remaining
    expect(await getCashBalance(db)).toBe(7000)

    // Credit sale of 10 bags @ 600 = 6000 (paid 2000, remaining 4000) => profit = 1000!
    await postSalesInvoice(
      {
        customerId: customer.id,
        paymentMethod: 'mixed',
        paidChannel: 'cash',
        paidAmount: 2000,
        invoiceDiscount: 0,
        items: [{ productId: prod.id, unitName: 'شيكارة', unitFactor: 1, qty: 10, unitPrice: 600, itemDiscount: 0 }],
      },
      db
    )
    expect(await getPartyBalance('customer', customer.id, db)).toBe(4500) // 500 + 4000
    expect(await getCashBalance(db)).toBe(9000) // 7000 + 2000

    // Collect 1500 from customer
    await collectFromCustomer({ customerId: customer.id, amount: 1500, paymentMethod: 'vodafone_cash' }, db)
    expect(await getPartyBalance('customer', customer.id, db)).toBe(3000)
    expect(await getCashBalance(db)).toBe(10500)

    // Pay 2000 to supplier
    await paySupplier({ supplierId: supplier.id, amount: 2000, paymentMethod: 'bank_transfer' }, db)
    expect(await getPartyBalance('supplier', supplier.id, db)).toBe(6000)
    expect(await getCashBalance(db)).toBe(8500)

    // Record expense of 300
    const expCat = (await db.expenseCategories.toArray())[0]
    const exp = await recordExpense(
      { categoryId: expCat.id, amount: 300, paymentMethod: 'cash', description: 'فاتورة كهرباء المحل' },
      db
    )
    expect(await getCashBalance(db)).toBe(8200)

    const metrics = await getDashboardMetrics(db)
    expect(metrics.netProfitMonth).toBe(700) // 1000 gross profit - 300 expense
    expect(metrics.cashBalance).toBe(8200) // Completely distinct from profit!
    expect(metrics.customerDebtTotal).toBe(3000)
    expect(metrics.supplierPayableTotal).toBe(6000)
    expect(metrics.inventoryValueAtCost).toBe(5000) // 10 bags remaining * 500

    // Cancel expense reverses cash
    await cancelExpense(exp.id, 'إدخال خاطئ', db)
    expect(await getCashBalance(db)).toBe(8500)
    const metricsAfter = await getDashboardMetrics(db)
    expect(metricsAfter.netProfitMonth).toBe(1000)

    const statement = await getPartyStatement('customer', customer.id, db)
    expect(statement[statement.length - 1].runningBalance).toBe(3000)

    expect((await runIntegrityCheck(db)).ok).toBe(true)
  })

  it('5. مرتجعات المبيعات والمشتريات وإلغاء الفواتير بحركات عكسية موثقة', async () => {
    const cat = (await db.categories.toArray())[0]
    const prod = await createProduct(
      {
        name: 'مخصب أحماض أمينية',
        categoryId: cat.id,
        productType: 'conditioner',
        baseUnit: 'لتر',
        purchasePrice: 80,
        salePrice: 120,
        lowStockThreshold: 5,
      },
      db
    )
    const supplier = await createSupplier({ name: 'شركة المخصبات' }, db)
    const customer = await createCustomer({ name: 'أحمد المزارع' }, db)

    // Purchase 10L @ 80 = 800 cash
    const pur = await postPurchaseInvoice(
      {
        supplierId: supplier.id,
        paymentMethod: 'cash',
        paidChannel: 'cash',
        paidAmount: 800,
        discount: 0,
        extraExpenses: 0,
        items: [{ productId: prod.id, unitName: 'لتر', unitFactor: 1, qty: 10, unitCost: 80 }],
      },
      db
    )

    // Sell 6L @ 120 = 720 credit
    const sale = await postSalesInvoice(
      {
        customerId: customer.id,
        paymentMethod: 'credit',
        paidChannel: 'cash',
        paidAmount: 0,
        invoiceDiscount: 0,
        items: [{ productId: prod.id, unitName: 'لتر', unitFactor: 1, qty: 6, unitPrice: 120, itemDiscount: 0 }],
      },
      db
    )
    expect(await getProductStock(prod.id, db)).toBe(4)

    // Sales return of 2L to customer account (240 EGP)
    await recordSalesReturn(
      {
        originalInvoiceId: sale.invoice.id,
        reason: 'زيادة عن حاجة العميل',
        refundMethod: 'account',
        paidChannel: 'cash',
        items: [{ invoiceItemId: sale.items[0].id, returnQtyBase: 2 }],
      },
      db
    )
    expect(await getProductStock(prod.id, db)).toBe(6)
    expect(await getPartyBalance('customer', customer.id, db)).toBe(480) // 720 - 240

    // Cannot cancel invoice with existing return
    await expect(cancelSalesInvoice(sale.invoice.id, 'اختبار', db)).rejects.toThrow()

    // Purchase return of 3L cash refund (240 EGP)
    await recordPurchaseReturn(
      {
        originalInvoiceId: pur.invoice.id,
        reason: 'عبوات غير مطابقة',
        refundMethod: 'cash',
        paidChannel: 'cash',
        items: [{ invoiceItemId: pur.items[0].id, returnQtyBase: 3 }],
      },
      db
    )
    expect(await getProductStock(prod.id, db)).toBe(3)
    expect(await getCashBalance(db)).toBe(-560) // -800 + 240

    // Separate cash sale to test full reversal cancellation
    const sale2 = await postSalesInvoice(
      {
        customerId: customer.id,
        paymentMethod: 'cash',
        paidChannel: 'cash',
        paidAmount: 240,
        invoiceDiscount: 0,
        items: [{ productId: prod.id, unitName: 'لتر', unitFactor: 1, qty: 2, unitPrice: 120, itemDiscount: 0 }],
      },
      db
    )
    expect(await getProductStock(prod.id, db)).toBe(1)
    expect(await getCashBalance(db)).toBe(-320)

    await cancelSalesInvoice(sale2.invoice.id, 'إلغاء بناء على طلب العميل', db)
    expect(await getProductStock(prod.id, db)).toBe(3)
    expect(await getCashBalance(db)).toBe(-560)
    expect(await getPartyBalance('customer', customer.id, db)).toBe(480)
    // Invoice must still exist as cancelled (never deleted!)
    const cancelledRecord = await db.salesInvoices.get(sale2.invoice.id)
    expect(cancelledRecord?.status).toBe('cancelled')

    // Cannot cancel purchase invoice after partial consumption
    await expect(cancelPurchaseInvoice(pur.invoice.id, 'تجربة', db)).rejects.toThrow()

    expect((await runIntegrityCheck(db)).ok).toBe(true)
  })

  it('6. الجرد الفعلي والتسويات المخزنية ومنع الرصيد السالب بدون إذن', async () => {
    const cat = (await db.categories.toArray())[0]
    const prod = await createProduct(
      {
        name: 'بذور طماطم هجين',
        categoryId: cat.id,
        productType: 'seeds',
        baseUnit: 'باكيت',
        purchasePrice: 300,
        salePrice: 400,
        lowStockThreshold: 2,
        openingStock: { qty: 10, batchNumber: 'SEED-1', expiryDate: '2027-08-01' },
      },
      db
    )

    // Selling 12 without override MUST fail
    await expect(
      postSalesInvoice(
        {
          paymentMethod: 'cash',
          paidChannel: 'cash',
          paidAmount: 4800,
          invoiceDiscount: 0,
          allowNegativeStockOverride: false,
          items: [{ productId: prod.id, unitName: 'باكيت', unitFactor: 1, qty: 12, unitPrice: 400, itemDiscount: 0 }],
        },
        db
      )
    ).rejects.toThrow()

    // Manual adjustment out: 1 damaged packet
    await recordManualStockAdjustment(
      { productId: prod.id, direction: 'out', qtyBase: 1, reason: 'عبوة تالفة أثناء النقل' },
      db
    )
    expect(await getProductStock(prod.id, db)).toBe(9)

    // Physical stock count finds 11 packets (+2 surplus)
    const batches = await getAvailableBatchesFEFO(prod.id, db)
    const cnt = await postStockCount(
      {
        notes: 'جرد نهاية الشهر',
        entries: [{ batchId: batches[0].id, countedQtyBase: 11, reason: 'زيادة فعلية عند الجرد' }],
      },
      db
    )
    expect(cnt.totalVarianceValue).toBe(600) // +2 * 300
    expect(await getProductStock(prod.id, db)).toBe(11)

    expect((await runIntegrityCheck(db)).ok).toBe(true)
  })

  it('7. النسخ الاحتياطي والاستعادة والتحقق من سلامة Checksum ورفض الملفات التالفة والتقارير', async () => {
    const cat = (await db.categories.toArray())[0]
    const prod = await createProduct(
      {
        name: 'كيلو كبريت ميكروني',
        categoryId: cat.id,
        productType: 'fungicide',
        baseUnit: 'كيلو',
        purchasePrice: 50,
        salePrice: 75,
        lowStockThreshold: 5,
        openingStock: { qty: 20, batchNumber: 'SUL-01', expiryDate: '2027-01-10' },
        additionalUnits: [{ unitName: 'جرام', factorToBase: 0.001 }],
      },
      db
    )
    await postSalesInvoice(
      {
        paymentMethod: 'cash',
        paidChannel: 'cash',
        paidAmount: 37.5,
        invoiceDiscount: 0,
        items: [{ productId: prod.id, unitName: 'جرام', unitFactor: 0.001, qty: 500, unitPrice: 0.075, itemDiscount: 0 }],
      },
      db
    )
    expect(await getProductStock(prod.id, db)).toBe(19.5)

    // Export backup
    const payload = await buildBackupPayload(db)
    const rawJson = JSON.stringify(payload)

    // Validate genuine backup
    const validRes = await validateBackupJSON(rawJson)
    expect(validRes.valid).toBe(true)
    expect(validRes.summary?.products).toBe(1)

    // Tamper with a number and ensure checksum REJECTS it!
    const tampered = JSON.parse(rawJson)
    tampered.data.salesInvoices[0].total = 999999
    const invalidRes = await validateBackupJSON(JSON.stringify(tampered))
    expect(invalidRes.valid).toBe(false)

    // Restore into a completely fresh DB
    const db2 = await createFreshDb()
    await restoreBackupPayload(validRes.payload!, db2)
    expect(await getProductStock(prod.id, db2)).toBe(19.5)
    expect(await getCashBalance(db2)).toBe(37.5)
    expect((await runIntegrityCheck(db2)).ok).toBe(true)

    // Verify period report calculations
    const report = await generatePeriodReport(todayISO(), todayISO(), db2)
    expect(report.netSales).toBe(37.5)
    expect(report.cogsTotal).toBe(25)
    expect(report.grossProfit).toBe(12.5)
    expect(report.inventoryTotalValue).toBe(975) // 19.5 * 50
  })
})
