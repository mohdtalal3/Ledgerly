import type { Table } from "dexie";
import { db, getSyncMeta, HYDRATED, LAST_SYNCED_AT, setSyncMeta } from "@/lib/db/dexie";
import { DELETABLE_TABLES, KEYS, SYNCABLE_TABLES, type AnyRow, type SyncableTable } from "@/lib/db/schema";

export type SyncPhase = "idle" | "syncing" | "synced" | "error";
export type SyncState = { online: boolean; phase: SyncPhase; pending: number; lastError?: string };

const MONEY_FIELDS: Record<SyncableTable, string[]> = {
  app_settings: ["usd_to_pkr_rate", "tax_percentage"],
  accounts: ["opening_balance"],
  expense_categories: [],
  income_sources: [],
  loan_contacts: [],
  loan_entries: ["original_amount", "exchange_rate", "amount_pkr", "amount_usd"],
  transactions: ["original_amount", "exchange_rate", "amount_pkr", "amount_usd"],
  transfers: ["original_amount", "exchange_rate", "fee_amount"],
  tax_liabilities: ["tax_percentage", "amount_pkr", "amount_usd"],
  tax_payments: ["amount_pkr", "amount_usd"],
};

let state: SyncState = { online: true, phase: "idle", pending: 0 };
const listeners = new Set<() => void>();
let inFlight: Promise<void> | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelay = 5_000;
let initialized = false;

export function subscribeSyncState(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getSyncState(): SyncState {
  return state;
}

function setState(patch: Partial<SyncState>) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

function tableFor(name: SyncableTable) {
  return db.table(name) as unknown as Table<AnyRow, string>;
}

function toServerRow(table: SyncableTable, row: AnyRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === "sync_status" || key === "local_updated_at") continue;
    if (key === "deleted_at" && DELETABLE_TABLES.includes(table)) continue;
    out[key] = value;
  }
  return out;
}

function fromServerRow(table: SyncableTable, row: Record<string, unknown>): AnyRow {
  const out: Record<string, unknown> = { ...row, sync_status: "synced" as const, local_updated_at: undefined };
  for (const field of MONEY_FIELDS[table]) {
    if (out[field] !== undefined && out[field] !== null) out[field] = String(out[field]);
  }
  if (table === "loan_contacts" && (out.name_key === undefined || out.name_key === null)) {
    out.name_key = String(out.name ?? "").trim().toLowerCase();
  }
  return out as unknown as AnyRow;
}

async function countPending(): Promise<number> {
  let pending = 0;
  for (const name of SYNCABLE_TABLES) {
    pending += await tableFor(name).where("sync_status").equals("pending").count();
  }
  return pending;
}

async function collectPushes() {
  const pushes: Array<{ table: SyncableTable; id: string; row: Record<string, unknown>; deletedAt: string | null }> = [];
  const snapshots = new Map<string, { local_updated_at: string }>();
  for (const name of SYNCABLE_TABLES) {
    const rows = await tableFor(name).where("sync_status").equals("pending").toArray();
    for (const row of rows) {
      const key = row[KEYS[name] as keyof AnyRow] as unknown as string;
      pushes.push({ table: name, id: key, row: toServerRow(name, row), deletedAt: (row as { deleted_at?: string | null }).deleted_at ?? null });
      snapshots.set(`${name}:${key}`, { local_updated_at: (row as { local_updated_at?: string }).local_updated_at ?? "" });
    }
  }
  return { pushes, snapshots };
}

async function markPushed(snapshots: Map<string, { local_updated_at: string }>, applied: Set<string>) {
  for (const name of SYNCABLE_TABLES) {
    const rows = await tableFor(name).where("sync_status").equals("pending").toArray();
    for (const row of rows) {
      const key = row[KEYS[name] as keyof AnyRow] as unknown as string;
      const tag = `${name}:${key}`;
      if (!applied.has(tag) && !applied.has(`${tag}:deleted`)) continue;
      const captured = snapshots.get(`${name}:${key}`);
      if (!captured) continue;
      if ((row as { local_updated_at?: string }).local_updated_at !== captured.local_updated_at) continue;
      const hardDeleted = DELETABLE_TABLES.includes(name) && (row as { deleted_at?: string | null }).deleted_at;
      if (hardDeleted) {
        await tableFor(name).delete(key);
      } else {
        await tableFor(name).update(key, { sync_status: "synced", local_updated_at: undefined });
      }
    }
  }
}

async function applyPulls(pulls: Partial<Record<SyncableTable, Record<string, unknown>[]>>) {
  for (const name of SYNCABLE_TABLES) {
    const rows = pulls[name];
    if (!rows) continue;
    const table = tableFor(name);
    if (DELETABLE_TABLES.includes(name)) {
      const remoteIds = new Set(rows.map((row) => String(row[KEYS[name]])));
      const localRows = await table.toArray();
      for (const row of localRows) {
        const key = row[KEYS[name] as keyof AnyRow] as unknown as string;
        if (remoteIds.has(key) || row.sync_status === "pending") continue;
        await table.delete(key);
      }
    }
    for (const row of rows) {
      const key = String(row[KEYS[name]]);
      const existing = await table.get(key);
      if (existing?.sync_status === "pending") continue;
      await table.put(fromServerRow(name, row));
    }
  }
}

async function runSync(): Promise<void> {
  setState({ phase: "syncing", lastError: undefined });
  const lastSyncedAt = await getSyncMeta(LAST_SYNCED_AT);
  const { pushes, snapshots } = await collectPushes();
  let response: Response;
  try {
    response = await fetch("/api/sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lastSyncedAt, pushes }),
    });
  } catch {
    setState({ phase: "error", lastError: "Network unavailable" });
    scheduleRetry();
    return;
  }
  if (!response.ok) {
    setState({ phase: "error", lastError: `Sync failed (${response.status})` });
    scheduleRetry();
    return;
  }
  const payload = (await response.json()) as { serverTime: string; pulls: Partial<Record<SyncableTable, Record<string, unknown>[]>>; applied: string[]; failures: Array<{ table: string; id: string; error: string }> };
  const appliedSet = new Set(payload.applied ?? []);
  await db.transaction("rw", [...SYNCABLE_TABLES.map((name) => db.table(name)), db.sync_meta], async () => {
    await markPushed(snapshots, appliedSet);
    await applyPulls(payload.pulls);
    await setSyncMeta(LAST_SYNCED_AT, payload.serverTime);
    await setSyncMeta(HYDRATED, "1");
  });
  retryDelay = 5_000;
  const failureCount = payload.failures?.length ?? 0;
  setState({ phase: failureCount > 0 ? "error" : "synced", pending: await countPending(), lastError: failureCount > 0 ? `${failureCount} change(s) failed to sync` : undefined });
}

function scheduleRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => { void sync(); }, retryDelay);
  retryDelay = Math.min(retryDelay * 2, 60_000);
}

export async function sync(): Promise<void> {
  if (typeof window === "undefined") return;
  if (!navigator.onLine) {
    setState({ online: false });
    return;
  }
  if (inFlight) return inFlight;
  inFlight = runSync()
    .catch((error) => {
      setState({ phase: "error", lastError: error instanceof Error ? error.message : "Sync failed" });
      scheduleRetry();
    })
    .finally(() => {
      inFlight = null;
      void countPending().then((pending) => setState({ pending }));
    });
  return inFlight;
}

export function scheduleSync() {
  if (typeof window === "undefined") return;
  void countPending().then((pending) => setState({ pending }));
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => { void sync(); }, 800);
}

export async function isHydrated(): Promise<boolean> {
  return (await getSyncMeta(HYDRATED)) === "1";
}

export function initSync() {
  if (typeof window === "undefined" || initialized) return;
  initialized = true;
  setState({ online: navigator.onLine });
  window.addEventListener("online", () => { setState({ online: true }); void sync(); });
  window.addEventListener("offline", () => setState({ online: false }));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void sync();
  });
  void sync();
}
