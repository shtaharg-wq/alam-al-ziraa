import React, { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  ArrowDownUp,
  ClipboardCheck,
  Edit3,
  Package,
  Plus,
  Search,
  Trash2,
} from 'lucide-react'
import { EmptyState, Modal, useToast } from '../components/UI'
import { db } from '../db/database'
import { createCategory, createProduct, updateProduct, type UnitInput } from '../services/catalogService'
import { postStockCount, recordManualStockAdjustment, sortBatchesFEFO } from '../services/inventoryService'
import {
  MOVEMENT_TYPE_LABELS,
  PRODUCT_TYPE_LABELS,
  type Product,
  type ProductType,
} from '../types/models'
import { daysUntil, formatDateAr, todayISO } from '../utils/dates'
import { formatMoney, formatQty } from '../utils/math'

type Tab = 'products' | 'batches' | 'count' | 'movements'

export function InventoryPage({ initialTab = 'products' }: { initialTab?: string }) {
  const { showToast } = useToast()
  const [tab, setTab] = useState<Tab>((['products', 'batches', 'count', 'movements'].includes(initialTab) ? initialTab : 'products') as Tab)
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState<string>('all')

  // Product modal state
  const [productModalOpen, setProductModalOpen] = useState(false)
  const [editingProduct, setEditingProduct] = useState<Product | null>(null)
  const [adjustModalProduct, setAdjustModalProduct] = useState<Product | null>(null)
  const [countModalOpen, setCountModalOpen] = useState(false)

  const settings = useLiveQuery(() => db.settings.get('app'), [])
  const categories = useLiveQuery(() => db.categories.toArray(), []) ?? []
  const products = useLiveQuery(() => db.products.toArray(), []) ?? []
  const productUnits = useLiveQuery(() => db.productUnits.toArray(), []) ?? []
  const batches = useLiveQuery(() => db.batches.toArray(), []) ?? []
  const movements = useLiveQuery(() => db.stockMovements.orderBy('createdAt').reverse().limit(150).toArray(), []) ?? []

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])

  const stockMap = useMemo(() => {
    const m = new Map<string, number>()
    for (const b of batches) {
      m.set(b.productId, (m.get(b.productId) ?? 0) + b.remainingQtyBase)
    }
    return m
  }, [batches])

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase()
    return products
      .filter((p) => (typeFilter === 'all' ? true : p.productType === typeFilter))
      .filter((p) => {
        if (!q) return true
        return (
          p.name.toLowerCase().includes(q) ||
          p.code.toLowerCase().includes(q) ||
          p.barcode.toLowerCase().includes(q) ||
          p.activeIngredient.toLowerCase().includes(q) ||
          p.manufacturer.toLowerCase().includes(q)
        )
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'ar'))
  }, [products, search, typeFilter])

  const activeBatchesFEFO = useMemo(() => {
    return sortBatchesFEFO(batches.filter((b) => b.remainingQtyBase > 0))
  }, [batches])

  const openNewProduct = () => {
    setEditingProduct(null)
    setProductModalOpen(true)
  }

  const openEditProduct = (p: Product) => {
    setEditingProduct(p)
    setProductModalOpen(true)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="seg-tabs">
        <button type="button" className={`seg-tab ${tab === 'products' ? 'active' : ''}`} onClick={() => setTab('products')}>
          الأصناف ({products.length})
        </button>
        <button type="button" className={`seg-tab ${tab === 'batches' ? 'active' : ''}`} onClick={() => setTab('batches')}>
          التشغيلات
        </button>
        <button type="button" className={`seg-tab ${tab === 'count' ? 'active' : ''}`} onClick={() => setTab('count')}>
          الجرد
        </button>
        <button type="button" className={`seg-tab ${tab === 'movements' ? 'active' : ''}`} onClick={() => setTab('movements')}>
          الحركات
        </button>
      </div>

      {/* TAB 1: PRODUCTS */}
      {tab === 'products' && (
        <>
          <div className="row-center">
            <div className="search-box" style={{ flex: 1 }}>
              <Search size={18} />
              <input
                type="search"
                className="form-input"
                placeholder="بحث بالاسم، الكود، الباركود، المادة الفعالة..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <button type="button" className="btn btn-primary" onClick={openNewProduct} style={{ flexShrink: 0 }}>
              <Plus size={18} /> صنف
            </button>
          </div>

          <select className="form-select" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="تصفية حسب نوع المنتج">
            <option value="all">جميع أنواع المنتجات</option>
            {Object.entries(PRODUCT_TYPE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>

          {filteredProducts.length === 0 ? (
            <EmptyState
              icon={<Package size={26} />}
              title={products.length === 0 ? 'لا توجد أصناف مسجلة بعد' : 'لا توجد نتائج مطابقة'}
              description={
                products.length === 0
                  ? 'ابدأ بإضافة أول صنف (مبيد، سماد، مخصب، بذور) مع وحدات القياس والأسعار.'
                  : 'جرّب تغيير كلمة البحث أو نوع المنتج.'
              }
              action={
                products.length === 0 ? (
                  <button type="button" className="btn btn-primary" onClick={openNewProduct}>
                    <Plus size={18} /> إضافة أول صنف
                  </button>
                ) : undefined
              }
            />
          ) : (
            <div className="list-stack">
              {filteredProducts.map((p) => {
                const stock = stockMap.get(p.id) ?? 0
                const isLow = stock <= p.lowStockThreshold
                const extraUnits = productUnits.filter((u) => u.productId === p.id && !u.isBase)
                return (
                  <div key={p.id} className="card" style={{ padding: 12 }}>
                    <div className="row-between" style={{ alignItems: 'flex-start' }}>
                      <div className="row-center" style={{ alignItems: 'flex-start', flex: 1, minWidth: 0 }}>
                        {p.imageDataUrl ? (
                          <img
                            src={p.imageDataUrl}
                            alt={p.name}
                            style={{ width: 48, height: 48, borderRadius: 10, objectFit: 'cover', border: '1px solid var(--border)', flexShrink: 0 }}
                          />
                        ) : (
                          <div style={{ width: 44, height: 44, borderRadius: 10, background: 'var(--brand-100)', color: 'var(--brand-800)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                            <Package size={20} />
                          </div>
                        )}
                        <div style={{ minWidth: 0 }}>
                          <div className="fw-bold text-sm">{p.name}</div>
                          <div className="text-xs muted">
                            {p.code} • {PRODUCT_TYPE_LABELS[p.productType]}
                            {p.manufacturer ? ` • ${p.manufacturer}` : ''}
                          </div>
                          {p.activeIngredient && (
                            <div className="text-xs muted">
                              المادة الفعالة: {p.activeIngredient} {p.concentration}
                            </div>
                          )}
                        </div>
                      </div>
                      <span className={`badge ${stock <= 0 ? 'badge-red' : isLow ? 'badge-amber' : 'badge-green'}`}>
                        {formatQty(stock)} {p.baseUnit}
                      </span>
                    </div>

                    <div className="divider" />
                    <div className="row-between text-xs">
                      <div>
                        <span className="muted">شراء: </span>
                        <span className="fw-bold num">{formatMoney(p.purchasePrice)}</span>
                        <span className="muted" style={{ marginRight: 10 }}>بيع: </span>
                        <span className="fw-bold num" style={{ color: 'var(--brand-700)' }}>{formatMoney(p.salePrice)}</span>
                      </div>
                      <div className="row-center" style={{ gap: 6 }}>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAdjustModalProduct(p)}>
                          <ArrowDownUp size={14} /> تسوية
                        </button>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditProduct(p)}>
                          <Edit3 size={14} /> تعديل
                        </button>
                      </div>
                    </div>
                    {extraUnits.length > 0 && (
                      <div className="text-xs muted mt-1">
                        وحدات إضافية: {extraUnits.map((u) => `${u.unitName} (${formatQty(u.factorToBase)} ${p.baseUnit})`).join(' • ')}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {/* TAB 2: BATCHES / EXPIRY */}
      {tab === 'batches' && (
        <>
          <div className="alert-box alert-info text-xs">
            يتم ترتيب التشغيلات تلقائياً حسب الأقرب انتهاءً للصلاحية أولاً (FEFO)، ويُفضّل صرف التشغيلة الأقرب عند البيع.
          </div>
          {activeBatchesFEFO.length === 0 ? (
            <EmptyState
              icon={<Package size={26} />}
              title="لا توجد تشغيلات برصيد حالي"
              description="تظهر هنا جميع الدفعات المتاحة وتواريخ الإنتاج والانتهاء عند الشراء أو إضافة رصيد افتتاحي."
            />
          ) : (
            <div className="list-stack">
              {activeBatchesFEFO.map((b) => {
                const prod = productMap.get(b.productId)
                const left = daysUntil(b.expiryDate)
                const alertDays = settings?.expiryAlertDays ?? 60
                return (
                  <div key={b.id} className="card" style={{ padding: 12 }}>
                    <div className="row-between">
                      <div>
                        <div className="fw-bold text-sm">{prod?.name ?? 'صنف'}</div>
                        <div className="text-xs muted">رقم التشغيلة: {b.batchNumber}</div>
                      </div>
                      <span className="badge badge-green">
                        {formatQty(b.remainingQtyBase)} {prod?.baseUnit}
                      </span>
                    </div>
                    <div className="row-between text-xs mt-1">
                      <span className="muted">
                        تكلفة الوحدة: <strong className="num">{formatMoney(b.unitCostBase)}</strong>
                      </span>
                      <span>
                        {b.expiryDate ? (
                          <span
                            className={`badge ${
                              left !== null && left <= 0
                                ? 'badge-red'
                                : left !== null && left <= alertDays
                                  ? 'badge-amber'
                                  : 'badge-muted'
                            }`}
                          >
                            ينتهي: {formatDateAr(b.expiryDate)}
                            {left !== null ? (left <= 0 ? ' (منتهي)' : ` (${left} يوم)`) : ''}
                          </span>
                        ) : (
                          <span className="badge badge-muted">بدون تاريخ صلاحية</span>
                        )}
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {/* TAB 3: PHYSICAL COUNT */}
      {tab === 'count' && (
        <>
          <div className="card">
            <h3 className="card-title mb-1"><ClipboardCheck size={18} color="var(--brand-700)" /> الجرد الفعلي وتسوية الفروقات</h3>
            <p className="text-xs muted" style={{ margin: '0 0 12px', lineHeight: 1.6 }}>
              لا يسمح النظام بتغيير كمية المخزون مباشرة. أي زيادة أو عجز يتم توثيقه كحركة مخزنية رسمية مرتبطة برقم جرد وسبب واضح.
            </p>
            <button
              type="button"
              className="btn btn-primary btn-block"
              disabled={activeBatchesFEFO.length === 0}
              onClick={() => setCountModalOpen(true)}
            >
              <ClipboardCheck size={18} /> بدء جلسة جرد فعلي جديدة
            </button>
          </div>
          <StockCountHistory />
        </>
      )}

      {/* TAB 4: MOVEMENTS LEDGER */}
      {tab === 'movements' && (
        <div className="list-stack">
          {movements.length === 0 ? (
            <EmptyState
              icon={<ArrowDownUp size={26} />}
              title="سجل الحركات فارغ"
              description="كل عملية شراء أو بيع أو مرتجع أو تسوية جرد ستُسجّل هنا تلقائياً بالتاريخ والتشغيلة والتكلفة."
            />
          ) : (
            movements.map((m) => {
              const prod = productMap.get(m.productId)
              const isIn = m.qtyChangeBase > 0
              return (
                <div key={m.id} className="list-item">
                  <div style={{ minWidth: 0 }}>
                    <div className="fw-bold text-sm">{prod?.name ?? 'صنف'}</div>
                    <div className="text-xs muted">
                      {MOVEMENT_TYPE_LABELS[m.movementType]} • {m.referenceNumber} • {formatDateAr(m.date)}
                    </div>
                    {m.reason && <div className="text-xs muted">{m.reason}</div>}
                  </div>
                  <div style={{ textAlign: 'left', flexShrink: 0 }}>
                    <span className={`badge ${isIn ? 'badge-green' : 'badge-red'}`}>
                      {isIn ? '+' : ''}{formatQty(m.qtyChangeBase)} {prod?.baseUnit}
                    </span>
                    <div className="text-xs muted num mt-1">{formatMoney(m.unitCostBase)}</div>
                  </div>
                </div>
              )
            })
          )}
        </div>
      )}

      {/* Product Create/Edit Modal */}
      {productModalOpen && (
        <ProductFormModal
          open={productModalOpen}
          product={editingProduct}
          categories={categories}
          existingUnits={editingProduct ? productUnits.filter((u) => u.productId === editingProduct.id && !u.isBase) : []}
          onClose={() => setProductModalOpen(false)}
          onSaved={(msg) => {
            setProductModalOpen(false)
            showToast(msg, 'success')
          }}
        />
      )}

      {/* Manual Adjustment Modal */}
      {adjustModalProduct && (
        <AdjustmentModal
          product={adjustModalProduct}
          batches={batches.filter((b) => b.productId === adjustModalProduct.id)}
          onClose={() => setAdjustModalProduct(null)}
          onDone={(msg) => {
            setAdjustModalProduct(null)
            showToast(msg, 'success')
          }}
        />
      )}

      {/* Stock Count Modal */}
      {countModalOpen && (
        <StockCountModal
          batches={activeBatchesFEFO}
          productMap={productMap}
          onClose={() => setCountModalOpen(false)}
          onDone={(msg) => {
            setCountModalOpen(false)
            showToast(msg, 'success')
          }}
        />
      )}
    </div>
  )
}

function StockCountHistory() {
  const counts = useLiveQuery(() => db.stockCounts.orderBy('createdAt').reverse().toArray(), []) ?? []
  if (counts.length === 0) return null
  return (
    <div className="list-stack">
      <div className="text-xs fw-bold muted">سجل جلسات الجرد السابقة</div>
      {counts.map((c) => (
        <div key={c.id} className="card" style={{ padding: 12 }}>
          <div className="row-between">
            <span className="fw-bold text-sm">{c.countNumber}</span>
            <span className="text-xs muted">{formatDateAr(c.date)}</span>
          </div>
          <div className="row-between text-xs mt-1">
            <span className="muted">عدد التشغيلات المجردة: {c.items.length}</span>
            <span className={`fw-bold num ${c.totalVarianceValue < 0 ? 'danger' : ''}`}>
              صافي الفرق: {formatMoney(c.totalVarianceValue)}
            </span>
          </div>
          {c.notes && <div className="text-xs muted mt-1">{c.notes}</div>}
        </div>
      ))}
    </div>
  )
}

function ProductFormModal({
  open,
  product,
  categories,
  existingUnits,
  onClose,
  onSaved,
}: {
  open: boolean
  product: Product | null
  categories: Array<{ id: string; name: string }>
  existingUnits: UnitInput[]
  onClose: () => void
  onSaved: (msg: string) => void
}) {
  const { showToast } = useToast()
  const [name, setName] = useState(product?.name ?? '')
  const [code, setCode] = useState(product?.code ?? '')
  const [barcode, setBarcode] = useState(product?.barcode ?? '')
  const [categoryId, setCategoryId] = useState(product?.categoryId ?? categories[0]?.id ?? '')
  const [newCategoryName, setNewCategoryName] = useState('')
  const [productType, setProductType] = useState<ProductType>(product?.productType ?? 'insecticide')
  const [manufacturer, setManufacturer] = useState(product?.manufacturer ?? '')
  const [activeIngredient, setActiveIngredient] = useState(product?.activeIngredient ?? '')
  const [concentration, setConcentration] = useState(product?.concentration ?? '')
  const [baseUnit, setBaseUnit] = useState(product?.baseUnit ?? 'عبوة')
  const [packageSize, setPackageSize] = useState(product?.packageSize ?? '')
  const [purchasePrice, setPurchasePrice] = useState(String(product?.purchasePrice ?? ''))
  const [salePrice, setSalePrice] = useState(String(product?.salePrice ?? ''))
  const [lowStockThreshold, setLowStockThreshold] = useState(String(product?.lowStockThreshold ?? 5))
  const [notes, setNotes] = useState(product?.notes ?? '')
  const [imageDataUrl, setImageDataUrl] = useState(product?.imageDataUrl ?? '')
  const [additionalUnits, setAdditionalUnits] = useState<Array<{ unitName: string; factorToBase: string; salePrice: string }>>(
    existingUnits.map((u) => ({
      unitName: u.unitName,
      factorToBase: String(u.factorToBase),
      salePrice: u.salePrice != null ? String(u.salePrice) : '',
    }))
  )
  // Optional opening stock on new product
  const [openingQty, setOpeningQty] = useState('')
  const [openingBatch, setOpeningBatch] = useState('')
  const [openingProdDate, setOpeningProdDate] = useState('')
  const [openingExpiry, setOpeningExpiry] = useState('')
  const [saving, setSaving] = useState(false)

  const handleImagePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const img = new Image()
      img.onload = () => {
        const canvas = document.createElement('canvas')
        const max = 320
        const scale = Math.min(1, max / Math.max(img.width, img.height))
        canvas.width = Math.round(img.width * scale)
        canvas.height = Math.round(img.height * scale)
        const ctx = canvas.getContext('2d')
        if (ctx) {
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
          setImageDataUrl(canvas.toDataURL('image/jpeg', 0.72))
        }
      }
      img.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  }

  const handleAddCategory = async () => {
    if (!newCategoryName.trim()) return
    try {
      const c = await createCategory(newCategoryName.trim())
      setCategoryId(c.id)
      setNewCategoryName('')
      showToast('تم إضافة التصنيف', 'success')
    } catch (err) {
      showToast((err as Error).message, 'error')
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    try {
      const parsedUnits: UnitInput[] = additionalUnits
        .filter((u) => u.unitName.trim())
        .map((u) => ({
          unitName: u.unitName.trim(),
          factorToBase: Number(u.factorToBase),
          salePrice: u.salePrice.trim() ? Number(u.salePrice) : null,
        }))

      if (product) {
        await updateProduct(product.id, {
          name,
          code,
          barcode,
          categoryId,
          productType,
          manufacturer,
          activeIngredient,
          concentration,
          baseUnit,
          packageSize,
          purchasePrice: Number(purchasePrice || 0),
          salePrice: Number(salePrice || 0),
          lowStockThreshold: Number(lowStockThreshold || 0),
          notes,
          imageDataUrl,
          additionalUnits: parsedUnits,
        })
        onSaved('تم تحديث بيانات الصنف بنجاح.')
      } else {
        const opQtyNum = Number(openingQty || 0)
        await createProduct({
          name,
          code,
          barcode,
          categoryId,
          productType,
          manufacturer,
          activeIngredient,
          concentration,
          baseUnit,
          packageSize,
          purchasePrice: Number(purchasePrice || 0),
          salePrice: Number(salePrice || 0),
          lowStockThreshold: Number(lowStockThreshold || 0),
          notes,
          imageDataUrl,
          additionalUnits: parsedUnits,
          openingStock:
            opQtyNum > 0
              ? {
                  qty: opQtyNum,
                  unitName: baseUnit,
                  unitCostBase: Number(purchasePrice || 0),
                  batchNumber: openingBatch,
                  productionDate: openingProdDate,
                  expiryDate: openingExpiry,
                }
              : undefined,
        })
        onSaved('تم إضافة الصنف بنجاح.')
      }
    } catch (err) {
      showToast((err as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      title={product ? 'تعديل الصنف' : 'إضافة صنف جديد'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={onClose}>
            إلغاء
          </button>
          <button type="submit" form="product-form" className="btn btn-primary" style={{ flex: 2 }} disabled={saving}>
            {saving ? 'جارٍ الحفظ...' : product ? 'حفظ التعديلات' : 'إضافة الصنف'}
          </button>
        </>
      }
    >
      <form id="product-form" onSubmit={handleSubmit}>
        <div className="form-group">
          <label className="form-label">اسم الصنف *</label>
          <input className="form-input" required value={name} onChange={(e) => setName(e.target.value)} placeholder="مثال: أبامكتين 1.8% - 1 لتر" />
        </div>

        <div className="form-row">
          <div className="form-group">
            <label className="form-label">كود الصنف (تلقائي إذا تُرك فارغاً)</label>
            <input className="form-input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="PRD-001" />
          </div>
          <div className="form-group">
            <label className="form-label">الباركود (اختياري)</label>
            <input className="form-input" value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder="622..." />
          </div>
        </div>

        <div className="form-row">
          <div className="form-group">
            <label className="form-label">نوع المنتج *</label>
            <select className="form-select" value={productType} onChange={(e) => setProductType(e.target.value as ProductType)}>
              {Object.entries(PRODUCT_TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
          <div className="form-group">
            <label className="form-label">التصنيف *</label>
            <select className="form-select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="row-center mb-2">
          <input className="form-input" style={{ minHeight: 38 }} placeholder="أو أضف تصنيفاً جديداً..." value={newCategoryName} onChange={(e) => setNewCategoryName(e.target.value)} />
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleAddCategory}>إضافة</button>
        </div>

        <div className="form-row">
          <div className="form-group">
            <label className="form-label">الشركة المنتجة</label>
            <input className="form-input" value={manufacturer} onChange={(e) => setManufacturer(e.target.value)} placeholder="سينجنتا / باير / كفر الزيات" />
          </div>
          <div className="form-group">
            <label className="form-label">حجم العبوة</label>
            <input className="form-input" value={packageSize} onChange={(e) => setPackageSize(e.target.value)} placeholder="1 لتر / 50 كجم" />
          </div>
        </div>

        <div className="form-row">
          <div className="form-group">
            <label className="form-label">المادة الفعالة</label>
            <input className="form-input" value={activeIngredient} onChange={(e) => setActiveIngredient(e.target.value)} placeholder="مثال: أبامكتين" />
          </div>
          <div className="form-group">
            <label className="form-label">التركيز</label>
            <input className="form-input" value={concentration} onChange={(e) => setConcentration(e.target.value)} placeholder="1.8% EC" />
          </div>
        </div>

        <div className="form-row">
          <div className="form-group">
            <label className="form-label">وحدة القياس الأساسية *</label>
            <input className="form-input" required value={baseUnit} onChange={(e) => setBaseUnit(e.target.value)} placeholder="عبوة / لتر / كيلو / جرام" />
          </div>
          <div className="form-group">
            <label className="form-label">حد التنبيه لانخفاض المخزون</label>
            <input className="form-input" type="number" step="any" min="0" value={lowStockThreshold} onChange={(e) => setLowStockThreshold(e.target.value)} />
          </div>
        </div>

        <div className="form-row">
          <div className="form-group">
            <label className="form-label">سعر الشراء الافتراضي (ج.م)</label>
            <input className="form-input" type="number" step="0.01" min="0" required value={purchasePrice} onChange={(e) => setPurchasePrice(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label">سعر البيع الافتراضي (ج.م)</label>
            <input className="form-input" type="number" step="0.01" min="0" required value={salePrice} onChange={(e) => setSalePrice(e.target.value)} />
          </div>
        </div>

        {/* Multi-unit conversions */}
        <div className="card mb-2" style={{ background: 'var(--surface-alt)', padding: 10 }}>
          <div className="row-between mb-1">
            <span className="fw-bold text-xs">وحدات القياس الإضافية (مثال: كرتونة = 12 عبوة، جرام = 0.001 كيلو)</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setAdditionalUnits((prev) => [...prev, { unitName: '', factorToBase: '', salePrice: '' }])}
            >
              <Plus size={14} /> وحدة
            </button>
          </div>
          {additionalUnits.map((u, idx) => (
            <div key={idx} className="row-center mb-1" style={{ gap: 6 }}>
              <input
                className="form-input"
                style={{ minHeight: 38, flex: 1.2 }}
                placeholder="اسم الوحدة"
                value={u.unitName}
                onChange={(e) =>
                  setAdditionalUnits((arr) => arr.map((x, i) => (i === idx ? { ...x, unitName: e.target.value } : x)))
                }
              />
              <input
                className="form-input"
                type="number"
                step="any"
                style={{ minHeight: 38, flex: 1 }}
                placeholder="كم أساسية؟"
                value={u.factorToBase}
                onChange={(e) =>
                  setAdditionalUnits((arr) => arr.map((x, i) => (i === idx ? { ...x, factorToBase: e.target.value } : x)))
                }
              />
              <input
                className="form-input"
                type="number"
                step="0.01"
                style={{ minHeight: 38, flex: 1 }}
                placeholder="سعر بيع"
                value={u.salePrice}
                onChange={(e) =>
                  setAdditionalUnits((arr) => arr.map((x, i) => (i === idx ? { ...x, salePrice: e.target.value } : x)))
                }
              />
              <button
                type="button"
                className="btn btn-danger-outline btn-sm"
                style={{ minWidth: 34, padding: 0 }}
                onClick={() => setAdditionalUnits((arr) => arr.filter((_, i) => i !== idx))}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>

        {/* Optional Opening Stock (new products only) */}
        {!product && (
          <div className="card mb-2" style={{ background: 'var(--brand-50)', padding: 10 }}>
            <div className="fw-bold text-xs mb-1">رصيد افتتاحي اختياري (يُسجّل كحركة مخزنية موثقة)</div>
            <div className="form-row">
              <div className="form-group" style={{ marginBottom: 6 }}>
                <label className="form-label">الكمية ({baseUnit})</label>
                <input className="form-input" type="number" step="any" min="0" value={openingQty} onChange={(e) => setOpeningQty(e.target.value)} placeholder="0" />
              </div>
              <div className="form-group" style={{ marginBottom: 6 }}>
                <label className="form-label">رقم التشغيلة</label>
                <input className="form-input" value={openingBatch} onChange={(e) => setOpeningBatch(e.target.value)} placeholder="اختياري" />
              </div>
            </div>
            <div className="form-row">
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">تاريخ الإنتاج</label>
                <input className="form-input" type="date" value={openingProdDate} onChange={(e) => setOpeningProdDate(e.target.value)} />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">تاريخ الانتهاء</label>
                <input className="form-input" type="date" value={openingExpiry} onChange={(e) => setOpeningExpiry(e.target.value)} />
              </div>
            </div>
          </div>
        )}

        <div className="form-group">
          <label className="form-label">صورة المنتج (اختيارية - تُضغط محلياً)</label>
          <input type="file" accept="image/*" className="form-input" onChange={handleImagePick} />
          {imageDataUrl && (
            <div className="row-center mt-1">
              <img src={imageDataUrl} alt="preview" style={{ width: 52, height: 52, borderRadius: 8, objectFit: 'cover' }} />
              <button type="button" className="btn btn-danger-outline btn-sm" onClick={() => setImageDataUrl('')}>إزالة الصورة</button>
            </div>
          )}
        </div>

        <div className="form-group">
          <label className="form-label">ملاحظات</label>
          <textarea className="form-textarea" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="ملاحظات الجرعة، التخزين، التحذيرات..." />
        </div>
      </form>
    </Modal>
  )
}

function AdjustmentModal({
  product,
  batches,
  onClose,
  onDone,
}: {
  product: Product
  batches: Array<{ id: string; batchNumber: string; remainingQtyBase: number; expiryDate: string }>
  onClose: () => void
  onDone: (msg: string) => void
}) {
  const { showToast } = useToast()
  const [direction, setDirection] = useState<'in' | 'out'>('out')
  const [qty, setQty] = useState('')
  const [batchId, setBatchId] = useState('')
  const [batchNumber, setBatchNumber] = useState('')
  const [expiryDate, setExpiryDate] = useState('')
  const [unitCost, setUnitCost] = useState(String(product.purchasePrice))
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)

  const handleSave = async () => {
    setSaving(true)
    try {
      await recordManualStockAdjustment({
        productId: product.id,
        direction,
        qtyBase: Number(qty),
        batchId: batchId || undefined,
        batchNumber,
        expiryDate,
        unitCostBase: Number(unitCost || 0),
        reason,
      })
      onDone('تم تسجيل التسوية المخزنية الموثقة بنجاح.')
    } catch (err) {
      showToast((err as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      title={`تسوية مخزنية: ${product.name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={onClose}>إلغاء</button>
          <button type="button" className="btn btn-primary" style={{ flex: 2 }} disabled={saving} onClick={handleSave}>
            اعتماد التسوية
          </button>
        </>
      }
    >
      <div className="seg-tabs mb-2">
        <button type="button" className={`seg-tab ${direction === 'out' ? 'active' : ''}`} onClick={() => setDirection('out')}>إخراج / عجز (-)</button>
        <button type="button" className={`seg-tab ${direction === 'in' ? 'active' : ''}`} onClick={() => setDirection('in')}>إدخال / زيادة (+)</button>
      </div>
      <div className="form-group">
        <label className="form-label">الكمية ({product.baseUnit}) *</label>
        <input className="form-input" type="number" step="any" min="0" value={qty} onChange={(e) => setQty(e.target.value)} />
      </div>
      <div className="form-group">
        <label className="form-label">التشغيلة (اختياري)</label>
        <select className="form-select" value={batchId} onChange={(e) => setBatchId(e.target.value)}>
          <option value="">{direction === 'out' ? 'تلقائي حسب الأقرب انتهاءً (FEFO)' : 'إنشاء تشغيلة جديدة'}</option>
          {batches.filter((b) => b.remainingQtyBase > 0 || direction === 'in').map((b) => (
            <option key={b.id} value={b.id}>
              {b.batchNumber} (المتاح: {formatQty(b.remainingQtyBase)}) {b.expiryDate ? `• ${b.expiryDate}` : ''}
            </option>
          ))}
        </select>
      </div>
      {direction === 'in' && !batchId && (
        <div className="form-row">
          <div className="form-group">
            <label className="form-label">رقم التشغيلة</label>
            <input className="form-input" value={batchNumber} onChange={(e) => setBatchNumber(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label">تاريخ الانتهاء</label>
            <input className="form-input" type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label">تكلفة الوحدة</label>
            <input className="form-input" type="number" step="0.01" value={unitCost} onChange={(e) => setUnitCost(e.target.value)} />
          </div>
        </div>
      )}
      <div className="form-group">
        <label className="form-label">سبب التسوية *</label>
        <input className="form-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثال: عبوة تالفة، فرق جرد، منتهي الصلاحية..." />
      </div>
    </Modal>
  )
}

function StockCountModal({
  batches,
  productMap,
  onClose,
  onDone,
}: {
  batches: Array<{ id: string; productId: string; batchNumber: string; remainingQtyBase: number; expiryDate: string }>
  productMap: Map<string, Product>
  onClose: () => void
  onDone: (msg: string) => void
}) {
  const { showToast } = useToast()
  const [counts, setCounts] = useState<Record<string, { qty: string; reason: string }>>(() => {
    const init: Record<string, { qty: string; reason: string }> = {}
    for (const b of batches) init[b.id] = { qty: String(b.remainingQtyBase), reason: '' }
    return init
  })
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)

  const handlePost = async () => {
    setSaving(true)
    try {
      const entries = batches.map((b) => ({
        batchId: b.id,
        countedQtyBase: Number(counts[b.id]?.qty ?? b.remainingQtyBase),
        reason: counts[b.id]?.reason ?? '',
      }))
      const result = await postStockCount({ date: todayISO(), notes, entries })
      onDone(`تم اعتماد الجرد ${result.countNumber} بنجاح.`)
    } catch (err) {
      showToast((err as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      title="جلسة الجرد الفعلي"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={onClose}>إلغاء</button>
          <button type="button" className="btn btn-primary" style={{ flex: 2 }} disabled={saving} onClick={handlePost}>
            اعتماد الجرد وتسجيل الفروقات
          </button>
        </>
      }
    >
      <div className="form-group">
        <label className="form-label">ملاحظات الجرد</label>
        <input className="form-input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="مثال: جرد نهاية الشهر" />
      </div>
      <div className="list-stack">
        {batches.map((b) => {
          const prod = productMap.get(b.productId)
          const counted = Number(counts[b.id]?.qty ?? b.remainingQtyBase)
          const diff = Math.round((counted - b.remainingQtyBase) * 10000) / 10000
          return (
            <div key={b.id} className="card" style={{ padding: 10 }}>
              <div className="row-between mb-1">
                <div>
                  <div className="fw-bold text-sm">{prod?.name}</div>
                  <div className="text-xs muted">تشغيلة {b.batchNumber} • بالنظام: {formatQty(b.remainingQtyBase)} {prod?.baseUnit}</div>
                </div>
                {diff !== 0 && (
                  <span className={`badge ${diff > 0 ? 'badge-green' : 'badge-red'}`}>
                    {diff > 0 ? '+' : ''}{formatQty(diff)}
                  </span>
                )}
              </div>
              <div className="form-row">
                <input
                  type="number"
                  step="any"
                  min="0"
                  className="form-input"
                  style={{ minHeight: 38 }}
                  value={counts[b.id]?.qty ?? ''}
                  onChange={(e) => setCounts((prev) => ({ ...prev, [b.id]: { ...prev[b.id], qty: e.target.value } }))}
                  placeholder="العد الفعلي"
                />
                {diff !== 0 && (
                  <input
                    className="form-input"
                    style={{ minHeight: 38 }}
                    value={counts[b.id]?.reason ?? ''}
                    onChange={(e) => setCounts((prev) => ({ ...prev, [b.id]: { ...prev[b.id], reason: e.target.value } }))}
                    placeholder="سبب الفرق *"
                  />
                )}
              </div>
            </div>
          )
        })}
      </div>
    </Modal>
  )
}
