import { DEFAULT_PROFILE_ID } from "@/lib/constants";
import { db } from "@/lib/db/dexie";
import type {
  AccountRow,
  CategoryRow,
  LoanContactRow,
  SettingsRow,
  SourceRow,
  TaxLiabilityRow,
  TransactionRow,
} from "@/lib/db/schema";
import { decimal } from "@/lib/finance";

export const PAGE_SIZE = 25;
const CREDIT_TYPES = ["income", "transfer_in", "loan_repayment", "opening_balance"];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type PageResult<T> = { items: T[]; count: number; page: number; pageSize: number; totalPages: number };

export type Settings = {
  app_name: string; default_currency: "PKR" | "USD"; usd_to_pkr_rate: string; tax_percentage: string;
  date_format: string; allow_negative_balances: boolean; theme: string;
};
export type Account = {
  id: string; name: string; account_type: string; default_currency: "PKR" | "USD"; opening_balance: string;
  current_balance?: string; icon?: string; notes?: string; is_archived?: boolean;
};
export type Category = { id: string; name: string; icon?: string; color?: string };
export type Source = { id: string; name: string };
export type Transaction = {
  id: string; type: string; transaction_date: string; original_amount: string; original_currency: "PKR" | "USD";
  amount_pkr: string; amount_usd: string; description: string; merchant?: string; account_id: string;
  accounts?: { name: string } | null; expense_categories?: { name: string } | null; income_sources?: { name: string } | null;
};
export type EditableTransaction = {
  id: string; type: "income" | "expense"; transaction_date: string; original_amount: string; original_currency: "PKR" | "USD";
  exchange_rate: string; description: string; merchant?: string | null; account_id: string; expense_category_id?: string | null;
  income_source_id?: string | null; notes?: string | null; reference?: string | null; taxable: boolean;
};
export type LoanContactSummary = { id: string; name: string; phone?: string | null; notes?: string | null; totalLentPkr: number; totalReturnedPkr: number; outstandingPkr: number; entryCount: number };
export type LoanEntry = { id: string; entry_type: "lend" | "repayment"; entry_date: string; original_amount: string; original_currency: "PKR" | "USD"; amount_pkr: string; amount_usd: string; notes?: string | null; loan_contacts: { name: string }; transactions: { accounts: { name: string } | null } | null };
export type EditableLoanEntry = { id: string; entry_type: "lend" | "repayment"; entry_date: string; original_amount: string; original_currency: "PKR" | "USD"; exchange_rate: string; notes?: string | null; contact_id: string; transaction_id: string; account_id: string };
export type PeriodSummary = { income: number; expenses: number; incomeCount: number; expenseCount: number; incomeMax: number; expenseMax: number; categories: Array<{ name: string; value: number }>; taxGenerated: number; taxPaid: number; openTaxCount: number };
export type TaxLiability = { id: string; amount_pkr: string; amount_usd: string; tax_percentage: string; status: string; created_at: string; income_description: string; income_date: string; income_original_amount: string; income_original_currency: "PKR" | "USD"; paid_pkr: string };
export type TaxGroup = { taxPercentage: string; outstandingPkr: number; liabilityCount: number };
export type LoanSummary = { totalLent: number; totalReturned: number; outstanding: number; peopleWithBalance: number };

function pageResult<T>(items: T[], count: number, page: number, pageSize = PAGE_SIZE): PageResult<T> {
  return { items, count, page, pageSize, totalPages: Math.max(1, Math.ceil(count / pageSize)) };
}

export function monthRange(month: string) {
  const safe = /^\d{4}-\d{2}$/.test(month) ? month : new Date().toISOString().slice(0, 7);
  const start = `${safe}-01`;
  const end = new Date(`${start}T00:00:00Z`);
  end.setUTCMonth(end.getUTCMonth() + 1);
  return { start, end: end.toISOString().slice(0, 10) };
}

export async function getSettingsRow(): Promise<SettingsRow | undefined> {
  return db.app_settings.get(DEFAULT_PROFILE_ID);
}

export async function getSettings(): Promise<Settings | null> {
  const row = await getSettingsRow();
  if (!row) return null;
  return {
    app_name: row.app_name, default_currency: row.default_currency, usd_to_pkr_rate: row.usd_to_pkr_rate,
    tax_percentage: row.tax_percentage, date_format: row.date_format, allow_negative_balances: row.allow_negative_balances,
    theme: row.theme,
  };
}

export function accountBalance(account: Pick<AccountRow, "id" | "default_currency" | "opening_balance">, transactions: TransactionRow[]) {
  let balance = decimal(account.opening_balance);
  for (const t of transactions) {
    if (t.account_id !== account.id) continue;
    const amount = account.default_currency === "PKR" ? t.amount_pkr : t.amount_usd;
    balance = balance.plus(decimal(amount).mul(CREDIT_TYPES.includes(t.type) ? 1 : -1));
  }
  return balance.toFixed(4);
}

export async function getAccounts(includeArchived = false): Promise<Account[]> {
  const rows = await db.accounts.toArray();
  const transactions = await db.transactions.filter((t) => !t.deleted_at).toArray();
  return rows
    .filter((row) => includeArchived || !row.is_archived)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((row) => ({
      id: row.id, name: row.name, account_type: row.account_type, default_currency: row.default_currency,
      opening_balance: row.opening_balance, current_balance: accountBalance(row, transactions),
      icon: row.icon ?? undefined, notes: row.notes ?? undefined, is_archived: row.is_archived,
    }));
}

export async function getCategories(includeArchived = false): Promise<Category[]> {
  const rows: CategoryRow[] = await db.expense_categories.toArray();
  return rows.filter((row) => includeArchived || !row.is_archived).sort((a, b) => a.sort_order - b.sort_order)
    .map((row) => ({ id: row.id, name: row.name, icon: row.icon ?? undefined, color: row.color ?? undefined }));
}

export async function getSources(includeArchived = false): Promise<Source[]> {
  const rows: SourceRow[] = await db.income_sources.toArray();
  return rows.filter((row) => includeArchived || !row.is_archived).sort((a, b) => a.sort_order - b.sort_order)
    .map((row) => ({ id: row.id, name: row.name }));
}

export async function activeTransactions(): Promise<TransactionRow[]> {
  return db.transactions.filter((t) => !t.deleted_at).toArray();
}

function searchMatches(text: string, search: string) {
  return text.toLowerCase().includes(search.toLowerCase());
}

export async function getTransactionsPage(options: { type?: string; month?: string; search?: string; accountId?: string; page?: number; pageSize?: number; includeSalaryExpenses?: boolean } = {}): Promise<PageResult<Transaction>> {
  const page = Number.isInteger(options.page) && Number(options.page) > 0 ? Number(options.page) : 1;
  const pageSize = options.pageSize ?? PAGE_SIZE;
  const rows = await activeTransactions();
  const search = options.search?.replaceAll(",", "").trim() ?? "";
  const range = options.month && /^\d{4}-\d{2}$/.test(options.month) ? monthRange(options.month) : null;
  const salaryIds = new Set((await db.expense_categories.toArray()).filter((c) => c.name.toLocaleLowerCase() === "salary" && !c.deleted_at).map((c) => c.id));
  const filtered = rows.filter((t) => {
    if (options.type && t.type !== options.type) return false;
    if (options.accountId && UUID_PATTERN.test(options.accountId) && t.account_id !== options.accountId) return false;
    if (options.month && range && (t.transaction_date < range.start || t.transaction_date >= range.end)) return false;
    if (search && !searchMatches(t.description ?? "", search) && !searchMatches(t.merchant ?? "", search)) return false;
    if (options.type === "expense" && options.includeSalaryExpenses === false && t.expense_category_id && salaryIds.has(t.expense_category_id)) return false;
    return true;
  }).sort((a, b) => a.transaction_date === b.transaction_date
    ? b.created_at.localeCompare(a.created_at)
    : b.transaction_date.localeCompare(a.transaction_date));
  const slice = filtered.slice((page - 1) * pageSize, page * pageSize);
  const [accounts, categories, sources] = await Promise.all([db.accounts.toArray(), db.expense_categories.toArray(), db.income_sources.toArray()]);
  const accountNames = new Map(accounts.map((a) => [a.id, a.name]));
  const categoryNames = new Map(categories.map((c) => [c.id, c.name]));
  const sourceNames = new Map(sources.map((s) => [s.id, s.name]));
  const items: Transaction[] = slice.map((t) => ({
    id: t.id, type: t.type, transaction_date: t.transaction_date, original_amount: t.original_amount,
    original_currency: t.original_currency, amount_pkr: t.amount_pkr, amount_usd: t.amount_usd, description: t.description,
    merchant: t.merchant ?? undefined, account_id: t.account_id,
    accounts: accountNames.has(t.account_id) ? { name: accountNames.get(t.account_id)! } : null,
    expense_categories: t.expense_category_id && categoryNames.has(t.expense_category_id) ? { name: categoryNames.get(t.expense_category_id)! } : null,
    income_sources: t.income_source_id && sourceNames.has(t.income_source_id) ? { name: sourceNames.get(t.income_source_id)! } : null,
  }));
  return pageResult(items, filtered.length, page, pageSize);
}

export async function getPeriodSummary(month: string, options: { includeSalaryExpenses?: boolean } = {}): Promise<PeriodSummary> {
  const { start, end } = monthRange(month);
  const rows = (await activeTransactions()).filter((t) => t.transaction_date >= start && t.transaction_date < end);
  const salaryIds = new Set((await db.expense_categories.toArray()).filter((c) => c.name.toLocaleLowerCase() === "salary" && !c.deleted_at).map((c) => c.id));
  const inPeriod = rows.filter((t) => !(options.includeSalaryExpenses === false && t.type === "expense" && t.expense_category_id && salaryIds.has(t.expense_category_id)));
  let income = decimal(0), expenses = decimal(0), incomeMax = decimal(0), expenseMax = decimal(0);
  let incomeCount = 0, expenseCount = 0;
  const categories = new Map<string, number>();
  const categoryNames = new Map((await db.expense_categories.toArray()).map((c) => [c.id, c.name]));
  for (const t of inPeriod) {
    if (t.type === "income") {
      income = income.plus(decimal(t.amount_pkr)); incomeCount += 1;
      incomeMax = decimal(t.amount_pkr).gt(incomeMax) ? decimal(t.amount_pkr) : incomeMax;
    } else if (t.type === "expense") {
      const amount = decimal(t.amount_pkr);
      expenses = expenses.plus(amount); expenseCount += 1;
      expenseMax = amount.gt(expenseMax) ? amount : expenseMax;
      const name = (t.expense_category_id && categoryNames.get(t.expense_category_id)) || "Other";
      categories.set(name, (categories.get(name) ?? 0) + amount.toNumber());
    }
  }
  const [liabilities, payments] = await Promise.all([
    db.tax_liabilities.filter((l) => !l.deleted_at).toArray(),
    db.tax_payments.filter((p) => !p.deleted_at).toArray(),
  ]);
  const taxGenerated = liabilities.reduce((total, l) => total.plus(decimal(l.amount_pkr)), decimal(0));
  const taxPaid = payments.reduce((total, p) => total.plus(decimal(p.amount_pkr)), decimal(0));
  const openTaxCount = liabilities.filter((l) => l.status !== "paid").length;
  return {
    income: income.toNumber(), expenses: expenses.toNumber(), incomeCount, expenseCount,
    incomeMax: incomeMax.toNumber(), expenseMax: expenseMax.toNumber(),
    categories: Array.from(categories, ([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value),
    taxGenerated: taxGenerated.toNumber(), taxPaid: taxPaid.toNumber(), openTaxCount,
  };
}

export async function getDashboard(month: string) {
  const [recent, accounts, summary] = await Promise.all([getTransactionsPage({ pageSize: 6 }), getAccounts(), getPeriodSummary(month)]);
  return {
    transactions: recent.items, accounts, income: summary.income, expenses: summary.expenses,
    net: summary.income - summary.expenses, taxGenerated: summary.taxGenerated, taxPaid: summary.taxPaid,
    outstandingTax: summary.taxGenerated - summary.taxPaid, categories: summary.categories,
  };
}

export async function getTransactionForEdit(id: string): Promise<EditableTransaction | null> {
  if (!UUID_PATTERN.test(id)) return null;
  const t = await db.transactions.get(id);
  if (!t || t.deleted_at || !["income", "expense"].includes(t.type)) return null;
  const liability = await db.tax_liabilities.where("income_transaction_id").equals(id).first();
  return {
    id: t.id, type: t.type as "income" | "expense", transaction_date: t.transaction_date, original_amount: t.original_amount,
    original_currency: t.original_currency, exchange_rate: t.exchange_rate, description: t.description,
    merchant: t.merchant, account_id: t.account_id, expense_category_id: t.expense_category_id,
    income_source_id: t.income_source_id, notes: t.notes, reference: t.reference,
    taxable: Number(liability?.tax_percentage ?? 0) > 0,
  };
}

export async function getTaxLiabilitiesPage(pageValue?: number): Promise<PageResult<TaxLiability>> {
  const page = Number.isInteger(pageValue) && Number(pageValue) > 0 ? Number(pageValue) : 1;
  const [rows, transactions] = await Promise.all([
    db.tax_liabilities.filter((l) => !l.deleted_at).toArray(),
    db.transactions.toArray(),
  ]);
  const paymentTotals = new Map<string, number>();
  for (const payment of await db.tax_payments.filter((p) => !p.deleted_at).toArray()) {
    paymentTotals.set(payment.liability_id, (paymentTotals.get(payment.liability_id) ?? 0) + Number(payment.amount_pkr));
  }
  const incomeById = new Map(transactions.map((t) => [t.id, t]));
  const items = rows
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
    .map((l: TaxLiabilityRow) => {
      const income = incomeById.get(l.income_transaction_id);
      return {
        id: l.id, amount_pkr: l.amount_pkr, amount_usd: l.amount_usd, tax_percentage: l.tax_percentage,
        status: l.status, created_at: l.created_at,
        income_description: income?.description ?? "", income_date: income?.transaction_date ?? "",
        income_original_amount: income?.original_amount ?? "0", income_original_currency: income?.original_currency ?? "PKR",
        paid_pkr: (paymentTotals.get(l.id) ?? 0).toFixed(4),
      };
    });
  return pageResult(items, rows.length, page);
}

export async function getOpenTaxGroups(): Promise<TaxGroup[]> {
  const settings = await getSettingsRow();
  const rate = decimal(settings?.usd_to_pkr_rate ?? 280);
  const minimum = rate.mul("0.00005").plus("0.0001");
  const rows = await db.tax_liabilities.filter((l) => !l.deleted_at).toArray();
  const paymentTotals = new Map<string, number>();
  for (const payment of await db.tax_payments.filter((p) => !p.deleted_at).toArray()) {
    paymentTotals.set(payment.liability_id, (paymentTotals.get(payment.liability_id) ?? 0) + Number(payment.amount_pkr));
  }
  const groups = new Map<string, { outstandingPkr: number; liabilityCount: number }>();
  for (const row of rows) {
    const due = decimal(row.amount_pkr).minus(decimal(paymentTotals.get(row.id) ?? 0));
    if (due.lt(minimum)) continue;
    const key = String(row.tax_percentage);
    const group = groups.get(key) ?? { outstandingPkr: 0, liabilityCount: 0 };
    group.outstandingPkr += due.toNumber();
    group.liabilityCount += 1;
    groups.set(key, group);
  }
  return Array.from(groups, ([taxPercentage, value]) => ({ taxPercentage, ...value }));
}

function aggregateContacts(contacts: LoanContactRow[], entries: Array<{ contact_id: string; entry_type: string; amount_pkr: string }>) {
  const byContact = new Map<string, { lent: number; returned: number; count: number }>();
  for (const entry of entries) {
    const totals = byContact.get(entry.contact_id) ?? { lent: 0, returned: 0, count: 0 };
    if (entry.entry_type === "lend") totals.lent += Number(entry.amount_pkr);
    else totals.returned += Number(entry.amount_pkr);
    totals.count += 1;
    byContact.set(entry.contact_id, totals);
  }
  return contacts.map((contact) => {
    const totals = byContact.get(contact.id) ?? { lent: 0, returned: 0, count: 0 };
    return {
      id: contact.id, name: contact.name, phone: contact.phone, notes: contact.notes,
      totalLentPkr: totals.lent, totalReturnedPkr: totals.returned,
      outstandingPkr: totals.lent - totals.returned, entryCount: totals.count,
    };
  });
}

export async function getLoanContacts(search?: string, pageValue?: number): Promise<PageResult<LoanContactSummary>> {
  const page = Number.isInteger(pageValue) && Number(pageValue) > 0 ? Number(pageValue) : 1;
  const [contacts, entries] = await Promise.all([
    db.loan_contacts.filter((c) => !c.is_archived && !c.deleted_at).toArray(),
    db.loan_entries.filter((e) => !e.deleted_at).toArray(),
  ]);
  const term = search?.replaceAll("%", "").trim().toLowerCase() ?? "";
  const items = aggregateContacts(contacts, entries)
    .filter((contact) => !term || contact.name.toLowerCase().includes(term))
    .sort((a, b) => a.name.localeCompare(b.name));
  return pageResult(items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), items.length, page);
}

export async function getLoanContactOptions(): Promise<LoanContactSummary[]> {
  const [contacts, entries] = await Promise.all([
    db.loan_contacts.filter((c) => !c.is_archived && !c.deleted_at).toArray(),
    db.loan_entries.filter((e) => !e.deleted_at).toArray(),
  ]);
  return aggregateContacts(contacts, entries).sort((a, b) => a.name.localeCompare(b.name));
}

export async function getLoanEntries(contactId?: string, pageValue?: number): Promise<PageResult<LoanEntry>> {
  const page = Number.isInteger(pageValue) && Number(pageValue) > 0 ? Number(pageValue) : 1;
  const [entries, contacts, accounts] = await Promise.all([
    db.loan_entries.filter((e) => !e.deleted_at).toArray(),
    db.loan_contacts.toArray(),
    db.accounts.toArray(),
  ]);
  const contactNames = new Map(contacts.map((c) => [c.id, c.name]));
  const accountNames = new Map(accounts.map((a) => [a.id, a.name]));
  const transactionAccount = new Map((await db.transactions.toArray()).map((t) => [t.id, t.account_id]));
  const rows = entries
    .filter((e) => !contactId || e.contact_id === contactId)
    .sort((a, b) => a.entry_date === b.entry_date ? b.created_at.localeCompare(a.created_at) : b.entry_date.localeCompare(a.entry_date));
  const items: LoanEntry[] = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((e) => {
    const accountName = transactionAccount.has(e.transaction_id)
      ? accountNames.get(transactionAccount.get(e.transaction_id)!) ?? null
      : null;
    return {
      id: e.id, entry_type: e.entry_type, entry_date: e.entry_date, original_amount: e.original_amount,
      original_currency: e.original_currency, amount_pkr: e.amount_pkr, amount_usd: e.amount_usd, notes: e.notes,
      loan_contacts: { name: contactNames.get(e.contact_id) ?? "Unknown" },
      transactions: { accounts: accountName ? { name: accountName } : null },
    };
  });
  return pageResult(items, rows.length, page);
}

export async function getLoanEntryForEdit(id?: string): Promise<EditableLoanEntry | null> {
  if (!id || !UUID_PATTERN.test(id)) return null;
  const entry = await db.loan_entries.get(id);
  if (!entry || entry.deleted_at) return null;
  const transaction = await db.transactions.get(entry.transaction_id);
  if (!transaction) return null;
  return {
    id: entry.id, entry_type: entry.entry_type, entry_date: entry.entry_date, original_amount: entry.original_amount,
    original_currency: entry.original_currency, exchange_rate: entry.exchange_rate, notes: entry.notes,
    contact_id: entry.contact_id, transaction_id: entry.transaction_id, account_id: transaction.account_id,
  };
}

export async function getLoanSummary(): Promise<LoanSummary> {
  const entries = await db.loan_entries.filter((e) => !e.deleted_at).toArray();
  let lent = decimal(0), returned = decimal(0);
  const perContact = new Map<string, number>();
  for (const entry of entries) {
    const amount = decimal(entry.amount_pkr);
    if (entry.entry_type === "lend") { lent = lent.plus(amount); perContact.set(entry.contact_id, (perContact.get(entry.contact_id) ?? 0) + amount.toNumber()); }
    else { returned = returned.plus(amount); perContact.set(entry.contact_id, (perContact.get(entry.contact_id) ?? 0) - amount.toNumber()); }
  }
  return {
    totalLent: lent.toNumber(), totalReturned: returned.toNumber(),
    outstanding: lent.minus(returned).toNumber(),
    peopleWithBalance: Array.from(perContact.values()).filter((value) => value > 0).length,
  };
}
