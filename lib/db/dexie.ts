import Dexie, { type Table } from "dexie";
import type {
  AccountRow,
  CategoryRow,
  LoanContactRow,
  LoanEntryRow,
  SettingsRow,
  SourceRow,
  TaxLiabilityRow,
  TaxPaymentRow,
  TransactionRow,
  TransferRow,
} from "@/lib/db/schema";

export type SyncMetaRow = { key: string; value: string };
export const LAST_SYNCED_AT = "lastSyncedAt";
export const HYDRATED = "hydrated";

export class LedgerlyDatabase extends Dexie {
  app_settings!: Table<SettingsRow, string>;
  accounts!: Table<AccountRow, string>;
  expense_categories!: Table<CategoryRow, string>;
  income_sources!: Table<SourceRow, string>;
  loan_contacts!: Table<LoanContactRow, string>;
  loan_entries!: Table<LoanEntryRow, string>;
  transactions!: Table<TransactionRow, string>;
  transfers!: Table<TransferRow, string>;
  tax_liabilities!: Table<TaxLiabilityRow, string>;
  tax_payments!: Table<TaxPaymentRow, string>;
  sync_meta!: Table<SyncMetaRow, string>;

  constructor() {
    super("ledgerly");
    this.version(1).stores({
      app_settings: "profile_id, sync_status",
      accounts: "id, sync_status, is_archived, name",
      expense_categories: "id, sync_status, is_archived, name",
      income_sources: "id, sync_status, is_archived, name",
      loan_contacts: "id, sync_status, name_key, is_archived",
      loan_entries: "id, sync_status, contact_id, transaction_id, entry_date",
      transactions: "id, sync_status, deleted_at, transaction_date, type, account_id, transfer_id, expense_category_id, income_source_id",
      transfers: "id, sync_status, deleted_at",
      tax_liabilities: "id, sync_status, deleted_at, income_transaction_id, status",
      tax_payments: "id, sync_status, deleted_at, liability_id, transaction_id",
      sync_meta: "key",
    });
  }
}

export const db = new LedgerlyDatabase();

export async function getSyncMeta(key: string): Promise<string | null> {
  const row = await db.sync_meta.get(key);
  return row?.value ?? null;
}

export async function setSyncMeta(key: string, value: string): Promise<void> {
  await db.sync_meta.put({ key, value });
}
