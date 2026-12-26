import { clampIdleMinutes } from '../shared/idle-sleep';

export interface ValidatedSettingsPatch {
  maxActive?: number;
  quotaStop?: number;
  quotaResume?: boolean;
  quotaShift?: number;
  idleSleep?: { on?: boolean; minutes?: number };
  autoTag?: boolean;
}

export type SettingsPatchResult =
  | { ok: true; patch: ValidatedSettingsPatch }
  | { ok: false; error: string };

/**
 * 驗證手機 /api/settings 送來的設定更新(與桌面版規則一致):
 * - maxActive: 整數 1..32
 * - quotaStop: 整數 0..100 (0 表示不限制)
 * - quotaResume: 布林值
 * - quotaShift: 整數 0..100 (0 表示關閉)
 * - idleSleep: 物件,可含 on (布林) 與 minutes (有限數字,由 clampIdleMinutes 夾進 60..10080)
 * - autoTag: 布林值
 * 欄位格式不對或超出範圍時整筆拒絕(400),避免清空或錯誤輸入把門檻改成 0。
 */
export function validateSettingsPatch(body: unknown): SettingsPatchResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: '設定內容不正確' };
  }
  const b = body as Record<string, unknown>;
  const patch: ValidatedSettingsPatch = {};

  if (b.maxActive !== undefined) {
    if (typeof b.maxActive !== 'number' || !Number.isInteger(b.maxActive) || b.maxActive < 1 || b.maxActive > 32) {
      return { ok: false, error: '同時執行上限須為 1 到 32 的整數' };
    }
    patch.maxActive = b.maxActive;
  }
  if (b.quotaStop !== undefined) {
    if (typeof b.quotaStop !== 'number' || !Number.isInteger(b.quotaStop) || b.quotaStop < 0 || b.quotaStop > 100) {
      return { ok: false, error: '額度上限須為 0 到 100 的整數' };
    }
    patch.quotaStop = b.quotaStop;
  }
  if (b.quotaResume !== undefined) {
    if (typeof b.quotaResume !== 'boolean') {
      return { ok: false, error: '額度恢復後自動繼續須為布林值' };
    }
    patch.quotaResume = b.quotaResume;
  }
  if (b.quotaShift !== undefined) {
    if (typeof b.quotaShift !== 'number' || !Number.isInteger(b.quotaShift) || b.quotaShift < 0 || b.quotaShift > 100) {
      return { ok: false, error: '自動調度門檻須為 0 到 100 的整數' };
    }
    patch.quotaShift = b.quotaShift;
  }
  if (b.idleSleep !== undefined) {
    if (!b.idleSleep || typeof b.idleSleep !== 'object' || Array.isArray(b.idleSleep)) {
      return { ok: false, error: '閒置休眠設定格式不正確' };
    }
    const raw = b.idleSleep as Record<string, unknown>;
    const idle: { on?: boolean; minutes?: number } = {};
    if (raw.on !== undefined) {
      if (typeof raw.on !== 'boolean') return { ok: false, error: '閒置休眠開關須為布林值' };
      idle.on = raw.on;
    }
    if (raw.minutes !== undefined) {
      if (typeof raw.minutes !== 'number' || !Number.isFinite(raw.minutes)) {
        return { ok: false, error: '閒置休眠分鐘數須為數字' };
      }
      idle.minutes = clampIdleMinutes(raw.minutes);
    }
    if (idle.on !== undefined || idle.minutes !== undefined) patch.idleSleep = idle;
  }
  if (b.autoTag !== undefined) {
    if (typeof b.autoTag !== 'boolean') {
      return { ok: false, error: '新節點無標籤提醒開關須為布林值' };
    }
    patch.autoTag = b.autoTag;
  }
  return { ok: true, patch };
}
