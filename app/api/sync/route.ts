import { NextRequest, NextResponse } from "next/server";
import { DEFAULT_PROFILE_ID } from "@/lib/constants";
import { readSession } from "@/lib/auth/session";
import { getUsdToPkrRate } from "@/lib/currency/server";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { DELETABLE_TABLES, type SyncableTable } from "@/lib/db/schema";

const COLUMNS: Record<SyncableTable, string[]> = {
  app_settings: ["profile_id", "app_name", "default_currency", "usd_to_pkr_rate", "tax_percentage", "date_format", "allow_negative_balances", "theme", "created_at", "updated_at"],
  accounts: ["id", "profile_id", "name", "account_type", "default_currency", "opening_balance", "icon", "notes", "sort_order", "is_archived", "created_at", "updated_at"],
  expense_categories: ["id", "profile_id", "name", "icon", "color", "sort_order", "is_archived", "created_at", "updated_at"],
  income_sources: ["id", "profile_id", "name", "sort_order", "is_archived", "created_at", "updated_at"],
  loan_contacts: ["id", "profile_id", "name", "phone", "notes", "is_archived", "created_at", "updated_at"],
  loan_entries: ["id", "profile_id", "contact_id", "transaction_id", "entry_type", "entry_date", "original_amount", "original_currency", "exchange_rate", "amount_pkr", "amount_usd", "notes", "created_at", "updated_at"],
  transactions: ["id", "profile_id", "account_id", "type", "transaction_date", "original_amount", "original_currency", "exchange_rate", "amount_pkr", "amount_usd", "description", "notes", "merchant", "reference", "expense_category_id", "income_source_id", "transfer_id", "created_at", "updated_at", "deleted_at"],
  transfers: ["id", "profile_id", "from_account_id", "to_account_id", "transfer_date", "original_amount", "original_currency", "exchange_rate", "fee_amount", "notes", "created_at", "updated_at", "deleted_at"],
  tax_liabilities: ["id", "profile_id", "income_transaction_id", "tax_percentage", "amount_pkr", "amount_usd", "status", "created_at", "updated_at"],
  tax_payments: ["id", "profile_id", "liability_id", "transaction_id", "amount_pkr", "amount_usd", "paid_at", "created_at"],
};

const WATERMARK_TABLES: SyncableTable[] = ["app_settings", "accounts", "expense_categories", "income_sources", "transactions", "transfers"];
const SNAPSHOT_TABLES: SyncableTable[] = ["loan_contacts", "loan_entries", "tax_liabilities", "tax_payments"];
const KEYS: Record<SyncableTable, string> = {
  app_settings: "profile_id", accounts: "id", expense_categories: "id", income_sources: "id",
  loan_contacts: "id", loan_entries: "id", transactions: "id", transfers: "id", tax_liabilities: "id", tax_payments: "id",
};
const PAGE_SIZE = 1000;

type PushOp = { table: SyncableTable; id: string; row: Record<string, unknown>; deletedAt: string | null };

function sanitize(table: SyncableTable, row: Record<string, unknown>) {
  const columns = COLUMNS[table];
  const clean: Record<string, unknown> = {};
  for (const column of columns) {
    if (row[column] === undefined) continue;
    clean[column] = row[column];
  }
  clean.profile_id = DEFAULT_PROFILE_ID;
  return clean;
}

export async function POST(request: NextRequest) {
  if (!await readSession()) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: { lastSyncedAt?: string | null; pushes?: PushOp[] };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const pushes = Array.isArray(body.pushes) ? body.pushes.slice(0, 5000) : [];
  const lastSyncedAt = typeof body.lastSyncedAt === "string" && !Number.isNaN(Date.parse(body.lastSyncedAt)) ? body.lastSyncedAt : null;
  const db = getSupabaseAdmin();
  const serverTime = new Date().toISOString();
  const applied: string[] = [];
  const failures: Array<{ table: string; id: string; error: string }> = [];

  for (const push of pushes) {
    const table = push?.table as SyncableTable;
    if (!COLUMNS[table] || typeof push.id !== "string") continue;
    try {
      if (push.deletedAt && DELETABLE_TABLES.includes(table)) {
        const { error } = await db.from(table).delete().eq(KEYS[table], push.id).eq("profile_id", DEFAULT_PROFILE_ID);
        if (error) throw new Error(error.message);
        applied.push(`${table}:${push.id}:deleted`);
        continue;
      }
      const clean = sanitize(table, push.row ?? {});
      if (!Object.keys(clean).length) continue;
      const { error } = await db.from(table).upsert(clean, { onConflict: KEYS[table] });
      if (error) throw new Error(error.message);
      applied.push(`${table}:${push.id}`);
    } catch (error) {
      failures.push({ table, id: push.id, error: error instanceof Error ? error.message : "Push failed" });
    }
  }

  let pulls: Partial<Record<SyncableTable, Record<string, unknown>[]>> = {};
  try {
    const rateRow = await db.from("app_settings").select("usd_to_pkr_rate").eq("profile_id", DEFAULT_PROFILE_ID).single();
    if (rateRow.data) await getUsdToPkrRate(String(rateRow.data.usd_to_pkr_rate));
    pulls = await pullAll(db, lastSyncedAt);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Pull failed", applied, failures }, { status: 502 });
  }

  return NextResponse.json({ serverTime, pulls, applied, failures });
}

type DbClient = ReturnType<typeof getSupabaseAdmin>;

async function pullTable(db: DbClient, table: SyncableTable, lastSyncedAt: string | null): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  let from = 0;
  while (true) {
    let builder = db.from(table)
      .select(COLUMNS[table].join(","))
      .eq("profile_id", DEFAULT_PROFILE_ID)
      .order(KEYS[table])
      .range(from, from + PAGE_SIZE - 1);
    if (lastSyncedAt && table !== "app_settings") builder = builder.gt("updated_at", lastSyncedAt);
    const { data, error } = await builder;
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as unknown as Record<string, unknown>[]));
    if ((data ?? []).length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return rows;
}

async function pullAll(db: DbClient, lastSyncedAt: string | null) {
  const pulls: Partial<Record<SyncableTable, Record<string, unknown>[]>> = {};
  for (const table of WATERMARK_TABLES) pulls[table] = await pullTable(db, table, lastSyncedAt);
  for (const table of SNAPSHOT_TABLES) pulls[table] = await pullTable(db, table, null);
  return pulls;
}
