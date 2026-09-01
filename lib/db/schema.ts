import type { Currency, TransactionType } from "@/lib/constants";

export type SyncStatus = "synced" | "pending";

export interface SyncMeta {
  sync_status: SyncStatus;
  local_updated_at: string;
  deleted_at?: string | null;
}

export interface SettingsRow extends SyncMeta {
  profile_id: string;
  app_name: string;
  default_currency: Currency;
  usd_to_pkr_rate: string;
  tax_percentage: string;
  date_format: string;
  allow_negative_balances: boolean;
  theme: string;
  created_at: string;
  updated_at: string;
}

export interface AccountRow extends SyncMeta {
  id: string;
  profile_id: string;
  name: string;
  account_type: "cash" | "bank" | "wallet";
  default_currency: Currency;
  opening_balance: string;
  icon: string | null;
  notes: string | null;
  sort_order: number;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
}

export interface CategoryRow extends SyncMeta {
  id: string;
  profile_id: string;
  name: string;
  icon: string | null;
  color: string | null;
  sort_order: number;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
}

export interface SourceRow extends SyncMeta {
  id: string;
  profile_id: string;
  name: string;
  sort_order: number;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
}

export interface LoanContactRow extends SyncMeta {
  id: string;
  profile_id: string;
  name: string;
  name_key: string;
  phone: string | null;
  notes: string | null;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
}

export interface TransactionRow extends SyncMeta {
  id: string;
  profile_id: string;
  account_id: string;
  type: TransactionType;
  transaction_date: string;
  original_amount: string;
  original_currency: Currency;
  exchange_rate: string;
  amount_pkr: string;
  amount_usd: string;
  description: string;
  notes: string | null;
  merchant: string | null;
  reference: string | null;
  expense_category_id: string | null;
  income_source_id: string | null;
  transfer_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface TransferRow extends SyncMeta {
  id: string;
  profile_id: string;
  from_account_id: string;
  to_account_id: string;
  transfer_date: string;
  original_amount: string;
  original_currency: Currency;
  exchange_rate: string;
  fee_amount: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface LoanEntryRow extends SyncMeta {
  id: string;
  profile_id: string;
  contact_id: string;
  transaction_id: string;
  entry_type: "lend" | "repayment";
  entry_date: string;
  original_amount: string;
  original_currency: Currency;
  exchange_rate: string;
  amount_pkr: string;
  amount_usd: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaxLiabilityRow extends SyncMeta {
  id: string;
  profile_id: string;
  income_transaction_id: string;
  tax_percentage: string;
  amount_pkr: string;
  amount_usd: string;
  status: "unpaid" | "partial" | "paid";
  created_at: string;
  updated_at: string;
}

export interface TaxPaymentRow extends SyncMeta {
  id: string;
  profile_id: string;
  liability_id: string;
  transaction_id: string;
  amount_pkr: string;
  amount_usd: string;
  paid_at: string;
  created_at: string;
}

export type SyncableTable =
  | "app_settings"
  | "accounts"
  | "expense_categories"
  | "income_sources"
  | "loan_contacts"
  | "loan_entries"
  | "transactions"
  | "transfers"
  | "tax_liabilities"
  | "tax_payments";

export type AnyRow =
  | SettingsRow
  | AccountRow
  | CategoryRow
  | SourceRow
  | LoanContactRow
  | LoanEntryRow
  | TransactionRow
  | TransferRow
  | TaxLiabilityRow
  | TaxPaymentRow;

export type RowForTable = {
  app_settings: SettingsRow;
  accounts: AccountRow;
  expense_categories: CategoryRow;
  income_sources: SourceRow;
  loan_contacts: LoanContactRow;
  loan_entries: LoanEntryRow;
  transactions: TransactionRow;
  transfers: TransferRow;
  tax_liabilities: TaxLiabilityRow;
  tax_payments: TaxPaymentRow;
};

export const SYNCABLE_TABLES: SyncableTable[] = [
  "app_settings",
  "accounts",
  "expense_categories",
  "income_sources",
  "loan_contacts",
  "loan_entries",
  "transactions",
  "transfers",
  "tax_liabilities",
  "tax_payments",
];

export const DELETABLE_TABLES: SyncableTable[] = [
  "loan_contacts",
  "loan_entries",
  "tax_liabilities",
  "tax_payments",
];

export const KEYS: Record<SyncableTable, string> = {
  app_settings: "profile_id",
  accounts: "id",
  expense_categories: "id",
  income_sources: "id",
  loan_contacts: "id",
  loan_entries: "id",
  transactions: "id",
  transfers: "id",
  tax_liabilities: "id",
  tax_payments: "id",
};
