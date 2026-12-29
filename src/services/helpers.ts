import type { AlamAlZiraaDB } from '../db/database'
import type { AuditLog } from '../types/models'
import { generateId } from '../utils/math'

/**
 * Generates sequential document numbers inside an active Dexie transaction.
 * Format: PREFIX-YYYY-0001
 */
export async function nextDocumentNumber(
  targetDb: AlamAlZiraaDB,
  prefix: 'SAL' | 'PUR' | 'SRT' | 'PRT' | 'CSH' | 'EXP' | 'CNT' | 'ADJ' | 'PRD'
): Promise<string> {
  const year = new Date().getFullYear()
  const key = `${prefix}-${year}`
  const current = await targetDb.counters.get(key)
  const nextVal = current ? current.value + 1 : 1
  await targetDb.counters.put({ id: key, year, value: nextVal })
  return `${prefix}-${year}-${String(nextVal).padStart(4, '0')}`
}

export async function addAuditLog(
  targetDb: AlamAlZiraaDB,
  params: {
    action: string
    entityType: string
    entityId: string
    entityRef: string
    summary: string
    details?: Record<string, unknown>
  }
): Promise<void> {
  const log: AuditLog = {
    id: generateId(),
    timestamp: new Date().toISOString(),
    action: params.action,
    entityType: params.entityType,
    entityId: params.entityId,
    entityRef: params.entityRef,
    summary: params.summary,
    details: params.details ? JSON.stringify(params.details) : '{}',
  }
  await targetDb.auditLogs.add(log)
}

export function assertPositive(value: number, message: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(message)
  }
}

export function assertNonNegative(value: number, message: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(message)
  }
}
