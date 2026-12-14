/**
 * Persistent stale-while-revalidate cache (in-memory + localStorage) for
 * SplitSpend groups and group workspaces.
 *
 * Scoped by `userId` so switching accounts never leaks cached data, and cleared
 * cleanly on sign-out. Enables 0ms instant rendering when reopening the app or
 * tapping a group while fresh data syncs silently in the background.
 */

import { apiCall } from './api';
import { currentMonthISO } from './format';
import type {
  ActivityItem,
  Budget,
  Expense,
  GroupDetail,
  GroupSummaryItem,
  GroupSummaryReport,
  Payment,
} from '../types';

export interface CachedGroupBundle {
  detail: GroupDetail;
  expenses: Expense[];
  summary?: GroupSummaryReport | null;
  budgets?: Budget[];
  payments?: Payment[];
  activity?: ActivityItem[];
  updatedAt: number;
}

const GROUPS_LS_PREFIX = 'ss.cache.groups.v1:';
const GROUP_LS_PREFIX = 'ss.cache.group.v1:';
const LAST_GROUP_LS_PREFIX = 'ss.cache.lastGroup.v1:';

const groupsMemCache = new Map<string, GroupSummaryItem[]>();
const groupMemCache = new Map<string, CachedGroupBundle>();
const prefetchInFlight = new Map<string, Promise<CachedGroupBundle | null>>();

function safeReadJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  try {
    const serialized = JSON.stringify(value);
    // Avoid bloating localStorage with oversized payloads (>400KB)
    if (serialized.length > 400_000) return;
    localStorage.setItem(key, serialized);
  } catch {
    // Ignore quota or storage restriction errors
  }
}

export function getCachedGroups(userId: string): GroupSummaryItem[] {
  if (!userId) return [];
  const mem = groupsMemCache.get(userId);
  if (mem) return mem;
  const stored = safeReadJson<GroupSummaryItem[]>(`${GROUPS_LS_PREFIX}${userId}`);
  if (Array.isArray(stored)) {
    groupsMemCache.set(userId, stored);
    return stored;
  }
  return [];
}

export function setCachedGroups(userId: string, groups: GroupSummaryItem[]): void {
  if (!userId) return;
  groupsMemCache.set(userId, groups);
  safeWriteJson(`${GROUPS_LS_PREFIX}${userId}`, groups);
}

export function getLastOpenedGroupId(userId: string): string | null {
  if (!userId) return null;
  try {
    return localStorage.getItem(`${LAST_GROUP_LS_PREFIX}${userId}`);
  } catch {
    return null;
  }
}

export function setLastOpenedGroupId(userId: string, groupId: string): void {
  if (!userId || !groupId) return;
  try {
    localStorage.setItem(`${LAST_GROUP_LS_PREFIX}${userId}`, groupId);
  } catch {
    // ignore
  }
}

export function getCachedGroupBundle(userId: string, groupId: string): CachedGroupBundle | null {
  if (!userId || !groupId) return null;
  const key = `${userId}:${groupId}`;
  const mem = groupMemCache.get(key);
  if (mem) return mem;
  const stored = safeReadJson<CachedGroupBundle>(`${GROUP_LS_PREFIX}${key}`);
  if (stored && stored.detail && stored.detail.group) {
    groupMemCache.set(key, stored);
    return stored;
  }
  return null;
}

export function updateCachedGroupBundle(
  userId: string,
  groupId: string,
  patch: Partial<CachedGroupBundle>
): CachedGroupBundle | null {
  if (!userId || !groupId) return null;
  const key = `${userId}:${groupId}`;
  const prev = getCachedGroupBundle(userId, groupId);
  let next: CachedGroupBundle | null = null;
  if (prev) {
    next = { ...prev, ...patch, updatedAt: Date.now() };
  } else if (patch.detail) {
    next = {
      detail: patch.detail,
      expenses: patch.expenses || [],
      summary: patch.summary,
      budgets: patch.budgets,
      payments: patch.payments,
      activity: patch.activity,
      updatedAt: Date.now(),
    };
  }
  if (next) {
    groupMemCache.set(key, next);
    // Persist the core workspace data (detail, expenses, summary, budgets)
    safeWriteJson(`${GROUP_LS_PREFIX}${key}`, {
      detail: next.detail,
      expenses: next.expenses.slice(0, 150),
      summary: next.summary,
      budgets: next.budgets,
      updatedAt: next.updatedAt,
    });
  }
  return next;
}

export function removeCachedGroupBundle(userId: string, groupId: string): void {
  if (!userId || !groupId) return;
  const key = `${userId}:${groupId}`;
  groupMemCache.delete(key);
  try {
    localStorage.removeItem(`${GROUP_LS_PREFIX}${key}`);
  } catch {
    // ignore
  }
}

export function clearUserCaches(userId?: string): void {
  if (userId) {
    groupsMemCache.delete(userId);
    for (const k of Array.from(groupMemCache.keys())) {
      if (k.startsWith(`${userId}:`)) groupMemCache.delete(k);
    }
  } else {
    groupsMemCache.clear();
    groupMemCache.clear();
  }
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (
        k.startsWith(GROUPS_LS_PREFIX) ||
        k.startsWith(GROUP_LS_PREFIX) ||
        k.startsWith(LAST_GROUP_LS_PREFIX)
      ) {
        if (!userId || k.includes(userId)) toRemove.push(k);
      }
    }
    toRemove.forEach((k) => localStorage.removeItem(k));
  } catch {
    // ignore
  }
}

/**
 * Fetch a full group workspace bundle in ONE Apps Script round-trip
 * (`getGroupBundle`), with automatic fallback to `getGroup` + `listExpenses`
 * if an older backend deployment doesn't yet expose `getGroupBundle`.
 */
export async function fetchGroupBundle(
  userId: string,
  groupId: string,
  opts?: { reportMonth?: string; budgetMonth?: string; limit?: number }
): Promise<CachedGroupBundle> {
  const reportMonth = opts?.reportMonth || currentMonthISO();
  const budgetMonth = opts?.budgetMonth || currentMonthISO();
  const limit = opts?.limit || 300;

  try {
    const res = await apiCall<{
      detail: GroupDetail;
      expenses: Expense[];
      summary: GroupSummaryReport | null;
      budgets: Budget[];
    }>('getGroupBundle', {
      groupId,
      reportMonth,
      budgetMonth,
      limit,
    });

    const bundle: CachedGroupBundle = {
      detail: res.detail,
      expenses: Array.isArray(res.expenses) ? res.expenses : [],
      summary: res.summary ?? null,
      budgets: Array.isArray(res.budgets) ? res.budgets : res.detail.budgets || [],
      updatedAt: Date.now(),
    };
    updateCachedGroupBundle(userId, groupId, bundle);
    return bundle;
  } catch (err: any) {
    // Backward-compatible fallback if Apps Script hasn't been redeployed yet
    if (err?.code === 'UNKNOWN_ACTION') {
      const [detail, expRes] = await Promise.all([
        apiCall<GroupDetail>('getGroup', { groupId }),
        apiCall<{ expenses: Expense[] }>('listExpenses', { groupId, limit }),
      ]);
      const bundle: CachedGroupBundle = {
        detail,
        expenses: expRes?.expenses || [],
        budgets: detail.budgets || [],
        updatedAt: Date.now(),
      };
      updateCachedGroupBundle(userId, groupId, bundle);
      return bundle;
    }
    throw err;
  }
}

/**
 * Silently warm the cache for a group (e.g., on landing page idle or hover/touch).
 * Coalesces duplicate calls and skips if freshly cached within the last 15 seconds.
 */
export function prefetchGroupBundle(userId: string, groupId: string): void {
  if (!userId || !groupId) return;
  const key = `${userId}:${groupId}`;
  const existing = getCachedGroupBundle(userId, groupId);
  if (existing && Date.now() - existing.updatedAt < 15_000) return;
  if (prefetchInFlight.has(key)) return;

  const p = fetchGroupBundle(userId, groupId)
    .catch(() => null)
    .finally(() => {
      prefetchInFlight.delete(key);
    });
  prefetchInFlight.set(key, p);
}
