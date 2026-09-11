import { DEFAULT_PROFILE_ID } from "@/lib/constants";
import { db } from "@/lib/db/dexie";
import type {
  AccountRow,
  CategoryRow,
  SourceRow,
  TaxLiabilityRow,
  TransactionRow,
  TransferRow,
} from "@/lib/db/schema";
import { accountBalance, getSettingsRow } from "@/lib/db/queries";
import {
  calculateLoanOutstanding,
  calculateTax,
  calculateTransferFee,
  calculateTransferNetAmount,
  convertMoney,
  decimal,
} from "@/lib/finance";
import { scheduleSync } from "@/lib/sync/sync-manager";
import {
  accountSchema,
  combinedTaxPaymentSchema,
  loanEntrySchema,
  settingsSchema,
  transactionSchema,
  transferSchema,
} from "@/lib/validations";

export type ActionState = { ok?: boolean; updated?: boolean; error?: string };

const text = (form: FormData, name: string) => String(form.get(name) ?? "");
const nowIso = () => new Date().toISOString();
const uuid = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(/[^0-9a-z-]/gi, "");

function pendingMeta() {
  return { sync_status: "pending" as const, local_updated_at: nowIso() };
}

async function taxPaymentsForLiability(liabilityId: string) {
  return db.tax_payments.where("liability_id").equals(liabilityId).filter((p) => !p.deleted_at).toArray();
}

async function liabilityStatus(liability: TaxLiabilityRow): Promise<"unpaid" | "partial" | "paid"> {
  const payments = await taxPaymentsForLiability(liability.id);
  const paid = payments.reduce((total, payment) => total.plus(decimal(payment.amount_pkr)), decimal(0));
  const due = decimal(liability.amount_pkr);
  if (due.lte(0) || paid.gte(due.minus("0.0001"))) return "paid";
  if (paid.gt(0)) return "partial";
  return "unpaid";
}

export async function saveTransaction(_: ActionState, form: FormData): Promise<ActionState> {
  const parsed = transactionSchema.safeParse({
    id: text(form, "id") || undefined, type: text(form, "type"), amount: text(form, "amount"), currency: text(form, "currency"),
    accountId: text(form, "accountId"), date: text(form, "date"), description: text(form, "description"), notes: text(form, "notes"),
    exchangeRate: text(form, "exchangeRate"), categoryId: text(form, "categoryId") || undefined, sourceId: text(form, "sourceId") || undefined,
    merchant: text(form, "merchant"), reference: text(form, "reference"), taxable: form.get("taxable") === "on",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form" };
  const value = parsed.data;
  let converted: ReturnType<typeof convertMoney>;
  try {
    converted = convertMoney(value.amount, value.currency, value.exchangeRate);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Check the amounts" };
  }
  try {
    await db.transaction("rw", [db.transactions, db.tax_liabilities, db.tax_payments, db.app_settings], async () => {
      if (value.id) {
        const existing = await db.transactions.get(value.id!);
        if (!existing || existing.deleted_at) throw new Error("Transaction not found");
        if (existing.type !== value.type || !["income", "expense"].includes(existing.type)) throw new Error("Transaction type cannot be changed while editing");
      }
      const timestamp = nowIso();
      const row: TransactionRow = {
        id: value.id ?? uuid(), profile_id: DEFAULT_PROFILE_ID, account_id: value.accountId, type: value.type,
        transaction_date: value.date, original_amount: String(value.amount), original_currency: value.currency,
        exchange_rate: String(value.exchangeRate), amount_pkr: converted.amountPkr, amount_usd: converted.amountUsd,
        description: value.description || (value.type === "income" ? "Income" : "Expense"),
        notes: value.notes || null, merchant: value.merchant || null, reference: value.reference || null,
        expense_category_id: value.categoryId ?? null, income_source_id: value.sourceId ?? null, transfer_id: null,
        created_at: timestamp, updated_at: timestamp, deleted_at: null, ...pendingMeta(),
      };
      await db.transactions.put(row);
      if (value.type === "income") {
        const settings = await db.app_settings.get(DEFAULT_PROFILE_ID);
        const taxRate = value.taxable ? Number(settings?.tax_percentage ?? 5) : 0;
        const amountPkr = calculateTax(converted.amountPkr, taxRate);
        const amountUsd = calculateTax(converted.amountUsd, taxRate);
        const existing = await db.tax_liabilities.where("income_transaction_id").equals(row.id).filter((l) => !l.deleted_at).first();
        const liability: TaxLiabilityRow = {
          id: existing?.id ?? uuid(), profile_id: DEFAULT_PROFILE_ID, income_transaction_id: row.id,
          tax_percentage: String(taxRate), amount_pkr: amountPkr, amount_usd: amountUsd,
          status: "unpaid", created_at: existing?.created_at ?? timestamp, updated_at: timestamp, deleted_at: null,
          ...pendingMeta(),
        };
        liability.status = await liabilityStatus(liability);
        await db.tax_liabilities.put(liability);
      }
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to save the transaction" };
  }
  scheduleSync();
  return { ok: true };
}

export async function deleteTransaction(id: string): Promise<void> {
  await db.transaction("rw", [db.transactions, db.transfers, db.tax_liabilities, db.tax_payments, db.loan_entries], async () => {
    const transaction = await db.transactions.get(id);
    if (!transaction || transaction.deleted_at) return;
    const deletedAt = nowIso();
    const tombstone = <T extends { sync_status: string; local_updated_at?: string; deleted_at?: string | null }>(row: T): T =>
      ({ ...row, ...pendingMeta(), deleted_at: deletedAt });
    if (transaction.transfer_id) {
      const linked = await db.transactions.where("transfer_id").equals(transaction.transfer_id).toArray();
      for (const row of linked) await db.transactions.put(tombstone(row));
      const transfer = await db.transfers.get(transaction.transfer_id);
      if (transfer) await db.transfers.put(tombstone(transfer));
    } else if (transaction.type === "income") {
      const liability = await db.tax_liabilities.where("income_transaction_id").equals(id).filter((l) => !l.deleted_at).first();
      if (liability) {
        const payments = await taxPaymentsForLiability(liability.id);
        for (const payment of payments) {
          await db.tax_payments.put(tombstone(payment));
          const paymentTransaction = await db.transactions.get(payment.transaction_id);
          if (paymentTransaction) await db.transactions.put(tombstone(paymentTransaction));
        }
        await db.tax_liabilities.put(tombstone(liability));
      }
      await db.transactions.put(tombstone(transaction));
    } else if (transaction.type === "tax_payment") {
      const payment = await db.tax_payments.where("transaction_id").equals(id).filter((p) => !p.deleted_at).first();
      if (payment) {
        await db.tax_payments.put(tombstone(payment));
        const liability = await db.tax_liabilities.get(payment.liability_id);
        if (liability && !liability.deleted_at) {
          const updated = { ...tombstone(liability), status: await liabilityStatus({ ...liability, deleted_at: null }) };
          await db.tax_liabilities.put(updated);
        }
      }
      await db.transactions.put(tombstone(transaction));
    } else if (transaction.type === "loan_out" || transaction.type === "loan_repayment") {
      const entry = await db.loan_entries.where("transaction_id").equals(id).first();
      if (entry) await db.loan_entries.put(tombstone(entry));
      await db.transactions.put(tombstone(transaction));
    } else {
      await db.transactions.put(tombstone(transaction));
    }
  });
  scheduleSync();
}

export async function saveTransfer(_: ActionState, form: FormData): Promise<ActionState> {
  const parsed = transferSchema.safeParse({
    fromAccountId: text(form, "fromAccountId"), toAccountId: text(form, "toAccountId"), amount: text(form, "amount"),
    currency: text(form, "currency"), date: text(form, "date"), exchangeRate: text(form, "exchangeRate"),
    feeMode: text(form, "feeMode"), fee: text(form, "fee"), notes: text(form, "notes"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the transfer" };
  const v = parsed.data;
  let converted: ReturnType<typeof convertMoney>;
  let feeAmount: string;
  let netAmount: string;
  try {
    converted = convertMoney(v.amount, v.currency, v.exchangeRate);
    feeAmount = calculateTransferFee(v.amount, v.fee, v.feeMode);
    netAmount = calculateTransferNetAmount(v.amount, feeAmount);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Check the transfer" };
  }
  try {
    const account = await db.accounts.get(v.fromAccountId);
    const settingsRow = await getSettingsRow();
    if (!account) return { error: "The source account was not found" };
    const active = await db.transactions.filter((t) => !t.deleted_at).toArray();
    const current = decimal(accountBalance(account, active));
    const debit = account.default_currency === "USD" ? decimal(converted.amountUsd) : decimal(converted.amountPkr);
    if (!settingsRow?.allow_negative_balances && current.lt(debit)) return { error: "The source account does not have enough money" };
    const timestamp = nowIso();
    const transferId = uuid();
    const feeConverted = Number(feeAmount) > 0 ? convertMoney(feeAmount, v.currency, v.exchangeRate) : { amountPkr: "0", amountUsd: "0" };
    const netConverted = convertMoney(netAmount, v.currency, v.exchangeRate);
    const otherCategory = (await db.expense_categories.toArray()).find((c) => c.name === "Other" && !c.deleted_at);
    await db.transaction("rw", [db.transfers, db.transactions], async () => {
      const transfer: TransferRow = {
        id: transferId, profile_id: DEFAULT_PROFILE_ID, from_account_id: v.fromAccountId, to_account_id: v.toAccountId,
        transfer_date: v.date, original_amount: String(v.amount), original_currency: v.currency, exchange_rate: String(v.exchangeRate),
        fee_amount: feeAmount, notes: v.notes || null, created_at: timestamp, updated_at: timestamp, deleted_at: null, ...pendingMeta(),
      };
      await db.transfers.put(transfer);
      const base = {
        profile_id: DEFAULT_PROFILE_ID, transaction_date: v.date, original_currency: v.currency,
        exchange_rate: String(v.exchangeRate), transfer_id: transferId, notes: v.notes || null,
        created_at: timestamp, updated_at: timestamp, deleted_at: null, ...pendingMeta(),
      };
      const rows: TransactionRow[] = [
        { ...base, id: uuid(), account_id: v.fromAccountId, type: "transfer_out", original_amount: netAmount, amount_pkr: netConverted.amountPkr, amount_usd: netConverted.amountUsd, description: `Account transfer (${v.amount} ${v.currency} total)`, notes: v.notes || null, merchant: null, reference: null, expense_category_id: null, income_source_id: null },
        { ...base, id: uuid(), account_id: v.toAccountId, type: "transfer_in", original_amount: netAmount, amount_pkr: netConverted.amountPkr, amount_usd: netConverted.amountUsd, description: "Account transfer received", notes: v.notes || null, merchant: null, reference: null, expense_category_id: null, income_source_id: null },
      ];
      if (Number(feeAmount) > 0) {
        rows.push({ ...base, id: uuid(), account_id: v.fromAccountId, type: "expense", original_amount: feeAmount, amount_pkr: feeConverted.amountPkr, amount_usd: feeConverted.amountUsd, description: `Transfer fee (${v.feeMode === "percent" ? `${v.fee}%` : "fixed"})`, notes: v.notes || null, merchant: null, reference: null, expense_category_id: otherCategory?.id ?? null, income_source_id: null });
      }
      await db.transactions.bulkPut(rows);
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to record the transfer" };
  }
  scheduleSync();
  return { ok: true };
}

export async function payCombinedTax(_: ActionState, form: FormData): Promise<ActionState> {
  const parsed = combinedTaxPaymentSchema.safeParse({
    taxPercentage: text(form, "taxPercentage"), accountId: text(form, "accountId"), amount: text(form, "amount"),
    date: text(form, "date"), notes: text(form, "notes"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the payment" };
  const v = parsed.data;
  try {
    const settings = await getSettingsRow();
    if (!settings) return { error: "Settings are not available yet" };
    const rate = decimal(settings.usd_to_pkr_rate);
    const minimum = rate.mul("0.00005").plus("0.0001");
    const liabilities = (await db.tax_liabilities.filter((l) => !l.deleted_at && String(l.tax_percentage) === String(v.taxPercentage)).toArray())
      .sort((a, b) => (a.created_at).localeCompare(b.created_at));
    const paymentTotals = new Map<string, number>();
    for (const payment of await db.tax_payments.filter((p) => !p.deleted_at).toArray()) {
      paymentTotals.set(payment.liability_id, (paymentTotals.get(payment.liability_id) ?? 0) + Number(payment.amount_pkr));
    }
    const open = liabilities
      .map((liability) => ({ liability, due: decimal(liability.amount_pkr).minus(decimal(paymentTotals.get(liability.id) ?? 0)) }))
      .filter((entry) => entry.due.gte(minimum))
      .sort((a, b) => a.liability.created_at.localeCompare(b.liability.created_at));
    if (!open.length) return { error: "There is no payable tax remaining" };
    const total = open.reduce((sum, entry) => sum.plus(entry.due), decimal(0));
    let remaining = decimal(v.amount);
    if (remaining.gt(total.plus("0.01"))) return { error: "Payment exceeds outstanding tax" };
    if (remaining.gt(total)) remaining = total;
    if (remaining.lt(minimum)) return { error: `Minimum tax payment is PKR ${minimum.toFixed(2)}` };
    const allocations: Array<{ liability: TaxLiabilityRow; amount: ReturnType<typeof decimal> }> = [];
    for (const entry of open) {
      if (remaining.lte(0)) break;
      const portion = remaining.lte(entry.due) ? remaining : entry.due;
      allocations.push({ liability: entry.liability, amount: portion });
      remaining = remaining.minus(portion);
    }
    const last = allocations.at(-1);
    if (last && last.amount.lt(minimum)) {
      const needed = minimum.minus(last.amount);
      let shifted = false;
      for (let index = allocations.length - 2; index >= 0; index--) {
        const available = allocations[index].amount.minus(minimum);
        if (available.gte(needed)) {
          allocations[index].amount = allocations[index].amount.minus(needed);
          last.amount = last.amount.plus(needed);
          shifted = true;
          break;
        }
      }
      if (!shifted) return { error: `This amount creates an unpayable rounding remainder. Pay at least PKR ${minimum.toFixed(2)} more or less.` };
    }
    const account = await db.accounts.get(v.accountId);
    if (!account) return { error: "The selected account was not found" };
    const active = await db.transactions.filter((t) => !t.deleted_at).toArray();
    const current = decimal(accountBalance(account, active));
    const converted = convertMoney(v.amount, "PKR", settings.usd_to_pkr_rate);
    const debit = account.default_currency === "USD" ? decimal(converted.amountUsd) : decimal(converted.amountPkr);
    if (!settings.allow_negative_balances && current.lt(debit)) return { error: "The selected account does not have enough money" };
    const timestamp = nowIso();
    await db.transaction("rw", [db.tax_liabilities, db.tax_payments, db.transactions], async () => {
      const paidByLiability = new Map<string, ReturnType<typeof decimal>>();
      for (const allocation of allocations) {
        const paymentConverted = convertMoney(allocation.amount.toFixed(4), "PKR", settings.usd_to_pkr_rate);
        const transactionId = uuid();
        await db.transactions.put({
          id: transactionId, profile_id: DEFAULT_PROFILE_ID, account_id: v.accountId, type: "tax_payment",
          transaction_date: v.date, original_amount: allocation.amount.toFixed(4), original_currency: "PKR",
          exchange_rate: settings.usd_to_pkr_rate, amount_pkr: paymentConverted.amountPkr, amount_usd: paymentConverted.amountUsd,
          description: "Tax payment", notes: v.notes || `Combined ${v.taxPercentage}% tax payment` || null, merchant: null, reference: null,
          expense_category_id: null, income_source_id: null, transfer_id: null,
          created_at: timestamp, updated_at: timestamp, deleted_at: null, ...pendingMeta(),
        });
        await db.tax_payments.put({
          id: uuid(), profile_id: DEFAULT_PROFILE_ID, liability_id: allocation.liability.id, transaction_id: transactionId,
          amount_pkr: paymentConverted.amountPkr, amount_usd: paymentConverted.amountUsd, paid_at: v.date,
          created_at: timestamp, ...pendingMeta(), deleted_at: null,
        });
        paidByLiability.set(allocation.liability.id, (paidByLiability.get(allocation.liability.id) ?? decimal(0)).plus(allocation.amount));
      }
      for (const [liabilityId, paid] of paidByLiability) {
        const liability = await db.tax_liabilities.get(liabilityId);
        if (!liability || liability.deleted_at) continue;
        const previous = decimal(paymentTotals.get(liabilityId) ?? 0);
        const totalPaid = previous.plus(paid);
        const due = decimal(liability.amount_pkr);
        const status = totalPaid.gte(due.minus("0.0001")) ? "paid" : totalPaid.gt(0) ? "partial" : "unpaid";
        await db.tax_liabilities.put({ ...liability, ...pendingMeta(), status, updated_at: timestamp });
      }
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to record the tax payment" };
  }
  scheduleSync();
  return { ok: true };
}

async function loanOutstandingWithout(contactId: string, excludeEntryId?: string) {
  let entries = await db.loan_entries.where("contact_id").equals(contactId).filter((e) => !e.deleted_at).toArray();
  if (excludeEntryId) entries = entries.filter((e) => e.id !== excludeEntryId);
  return decimal(calculateLoanOutstanding(entries.map((entry) => ({ entryType: entry.entry_type, amountPkr: entry.amount_pkr }))));
}

export async function saveLoanEntry(_: ActionState, form: FormData): Promise<ActionState> {
  const parsed = loanEntrySchema.safeParse({
    entryId: text(form, "entryId") || undefined, entryType: text(form, "entryType"), contactId: text(form, "contactId") || undefined,
    personName: text(form, "personName"), accountId: text(form, "accountId"), amount: text(form, "amount"),
    currency: text(form, "currency"), date: text(form, "date"), exchangeRate: text(form, "exchangeRate"), notes: text(form, "notes"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the loan entry" };
  const v = parsed.data;
  try {
    const timestamp = nowIso();
    await db.transaction("rw", [db.loan_contacts, db.loan_entries, db.transactions, db.accounts, db.app_settings], async () => {
      let existing: { entry_type: "lend" | "repayment"; contact_id: string; transaction_id: string; account_id: string; amount_pkr: string; amount_usd: string } | null = null;
      if (v.entryId) {
        const entry = await db.loan_entries.get(v.entryId!);
        if (!entry || entry.deleted_at) throw new Error("Loan entry not found");
        const transaction = await db.transactions.get(entry.transaction_id);
        if (!transaction) throw new Error("Linked loan transaction not found");
        existing = {
          entry_type: entry.entry_type, contact_id: entry.contact_id, transaction_id: entry.transaction_id,
          account_id: transaction.account_id, amount_pkr: transaction.amount_pkr, amount_usd: transaction.amount_usd,
        };
        if (existing.entry_type !== v.entryType) throw new Error("Loan entry type cannot be changed while editing");
      }
      let contact = v.contactId ? await db.loan_contacts.get(v.contactId) : undefined;
      if (!contact && !v.contactId) {
        const name = v.personName.trim();
        contact = (await db.loan_contacts.where("name_key").equals(name.toLocaleLowerCase()).filter((c) => !c.deleted_at).first());
        if (!contact && v.entryType === "lend") {
          contact = {
            id: uuid(), profile_id: DEFAULT_PROFILE_ID, name, name_key: name.toLocaleLowerCase(), phone: null, notes: null,
            is_archived: false, created_at: timestamp, updated_at: timestamp, deleted_at: null, ...pendingMeta(),
          };
          await db.loan_contacts.put(contact);
        }
      }
      if (!contact || contact.deleted_at) throw new Error(v.entryType === "repayment" ? "Choose an existing person for a repayment" : "Unable to find or create this person");
      const converted = convertMoney(v.amount, v.currency, v.exchangeRate);
      const baseOutstanding = await loanOutstandingWithout(contact.id, v.entryId);
      if (v.entryType === "repayment" && decimal(converted.amountPkr).gt(baseOutstanding)) throw new Error(`Repayment exceeds ${contact.name}'s outstanding balance`);
      if (v.entryType === "lend" && baseOutstanding.plus(converted.amountPkr).lt(0)) throw new Error("Loan amount cannot be less than repayments already recorded");
      if (existing && existing.contact_id !== contact.id) {
        const oldOutstanding = await loanOutstandingWithout(existing.contact_id, v.entryId);
        if (oldOutstanding.lt(0)) throw new Error("This loan cannot be moved because its original person has repayments linked to it");
      }
      if (v.entryType === "lend") {
        const account = await db.accounts.get(v.accountId);
        const settings = await getSettingsRow();
        if (account) {
          const active = await db.transactions.filter((t) => !t.deleted_at).toArray();
          const current = decimal(accountBalance(account, active));
          const debit = account.default_currency === "USD" ? decimal(converted.amountUsd) : decimal(converted.amountPkr);
          const restored = existing?.account_id === v.accountId
            ? (account.default_currency === "USD" ? decimal(existing.amount_usd) : decimal(existing.amount_pkr))
            : decimal(0);
          if (!settings?.allow_negative_balances && current.plus(restored).lt(debit)) throw new Error("The selected account does not have enough money");
        }
      }
      const transactionType = v.entryType === "lend" ? "loan_out" : "loan_repayment";
      const description = v.entryType === "lend" ? `Loan to ${contact.name}` : `Loan repayment from ${contact.name}`;
      if (existing) {
        const previousTransaction = await db.transactions.get(existing.transaction_id);
        await db.transactions.put({
          ...(previousTransaction ?? { id: existing.transaction_id, created_at: timestamp, transfer_id: null }),
          id: existing.transaction_id, profile_id: DEFAULT_PROFILE_ID, account_id: v.accountId, type: transactionType,
          transaction_date: v.date, original_amount: String(v.amount), original_currency: v.currency,
          exchange_rate: String(v.exchangeRate), amount_pkr: converted.amountPkr, amount_usd: converted.amountUsd,
          description, notes: v.notes || null, merchant: null, reference: null, expense_category_id: null, income_source_id: null,
          updated_at: timestamp, deleted_at: null, ...pendingMeta(),
        });
        const previousEntry = await db.loan_entries.get(v.entryId!);
        await db.loan_entries.put({
          ...(previousEntry ?? { created_at: timestamp }),
          id: v.entryId!, profile_id: DEFAULT_PROFILE_ID, contact_id: contact.id, transaction_id: existing.transaction_id,
          entry_type: v.entryType, entry_date: v.date, original_amount: String(v.amount), original_currency: v.currency,
          exchange_rate: String(v.exchangeRate), amount_pkr: converted.amountPkr, amount_usd: converted.amountUsd,
          notes: v.notes || null, updated_at: timestamp, deleted_at: null, ...pendingMeta(),
        });
        if (existing.contact_id !== contact.id) {
          const remaining = await db.loan_entries.where("contact_id").equals(existing.contact_id).filter((e) => !e.deleted_at && e.id !== v.entryId).count();
          if (!remaining) {
            const oldContact = await db.loan_contacts.get(existing.contact_id);
            if (oldContact) await db.loan_contacts.put({ ...oldContact, ...pendingMeta(), deleted_at: timestamp, updated_at: timestamp });
          }
        }
        return;
      }
      const transactionId = uuid();
      await db.transactions.put({
        id: transactionId, profile_id: DEFAULT_PROFILE_ID, account_id: v.accountId, type: transactionType,
        transaction_date: v.date, original_amount: String(v.amount), original_currency: v.currency,
        exchange_rate: String(v.exchangeRate), amount_pkr: converted.amountPkr, amount_usd: converted.amountUsd,
        description, notes: v.notes || null, merchant: null, reference: null, expense_category_id: null, income_source_id: null,
        transfer_id: null, created_at: timestamp, updated_at: timestamp, deleted_at: null, ...pendingMeta(),
      });
      await db.loan_entries.put({
        id: uuid(), profile_id: DEFAULT_PROFILE_ID, contact_id: contact.id, transaction_id: transactionId,
        entry_type: v.entryType, entry_date: v.date, original_amount: String(v.amount), original_currency: v.currency,
        exchange_rate: String(v.exchangeRate), amount_pkr: converted.amountPkr, amount_usd: converted.amountUsd,
        notes: v.notes || null, created_at: timestamp, updated_at: timestamp, deleted_at: null, ...pendingMeta(),
      });
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to save the loan entry" };
  }
  scheduleSync();
  return { ok: true };
}

export async function deleteLoanEntry(id: string): Promise<void> {
  await db.transaction("rw", [db.loan_entries, db.loan_contacts, db.transactions], async () => {
    const entry = await db.loan_entries.get(id);
    if (!entry || entry.deleted_at) return;
    const timestamp = nowIso();
    await db.loan_entries.put({ ...entry, ...pendingMeta(), deleted_at: timestamp, updated_at: timestamp });
    const transaction = await db.transactions.get(entry.transaction_id);
    if (transaction) await db.transactions.put({ ...transaction, ...pendingMeta(), deleted_at: timestamp, updated_at: timestamp });
    const remaining = await db.loan_entries.where("contact_id").equals(entry.contact_id).filter((e) => !e.deleted_at && e.id !== id).count();
    if (!remaining) {
      const contact = await db.loan_contacts.get(entry.contact_id);
      if (contact && !contact.deleted_at) await db.loan_contacts.put({ ...contact, ...pendingMeta(), deleted_at: timestamp, updated_at: timestamp });
    }
  });
  scheduleSync();
}

export async function saveAccount(_: ActionState, form: FormData): Promise<ActionState> {
  const parsed = accountSchema.safeParse({
    id: text(form, "id") || undefined, name: text(form, "name"), type: text(form, "type"), currency: text(form, "currency"),
    openingBalance: text(form, "openingBalance"), icon: text(form, "icon"), notes: text(form, "notes"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the account" };
  const v = parsed.data;
  const timestamp = nowIso();
  const existing = v.id ? await db.accounts.get(v.id) : undefined;
  if (v.id && !existing) return { error: "Account not found" };
  const row: AccountRow = {
    id: v.id ?? uuid(), profile_id: DEFAULT_PROFILE_ID, name: v.name, account_type: v.type, default_currency: v.currency,
    opening_balance: String(v.openingBalance), icon: v.icon || null, notes: v.notes || null,
    sort_order: existing?.sort_order ?? 0, is_archived: existing?.is_archived ?? false,
    created_at: existing?.created_at ?? timestamp, updated_at: timestamp, deleted_at: null, ...pendingMeta(),
  };
  await db.accounts.put(row);
  scheduleSync();
  return { ok: true };
}

export async function saveSettings(_: ActionState, form: FormData): Promise<ActionState> {
  const parsed = settingsSchema.safeParse({
    appName: text(form, "appName"), defaultCurrency: text(form, "defaultCurrency"), taxPercentage: text(form, "taxPercentage"),
    dateFormat: text(form, "dateFormat"), allowNegativeBalances: form.get("allowNegativeBalances") === "on", theme: text(form, "theme"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the settings" };
  const v = parsed.data;
  const existing = await getSettingsRow();
  if (!existing) return { error: "Settings are not available yet" };
  await db.app_settings.put({
    ...existing, app_name: v.appName, default_currency: v.defaultCurrency, tax_percentage: String(v.taxPercentage),
    date_format: v.dateFormat, allow_negative_balances: v.allowNegativeBalances, theme: v.theme,
    updated_at: nowIso(), ...pendingMeta(),
  });
  scheduleSync();
  return { ok: true };
}

export async function saveCategory(_: ActionState, form: FormData): Promise<ActionState> {
  const id = text(form, "id");
  const name = text(form, "name").trim();
  if (!name || name.length > 80) return { error: "Enter a category name" };
  const timestamp = nowIso();
  const existing = id ? await db.expense_categories.get(id) : undefined;
  if (id && !existing) return { error: "Category not found" };
  const row: CategoryRow = {
    id: id || uuid(), profile_id: DEFAULT_PROFILE_ID, name, icon: text(form, "icon") || "Shapes", color: existing?.color ?? null,
    sort_order: existing?.sort_order ?? 0, is_archived: existing?.is_archived ?? false,
    created_at: existing?.created_at ?? timestamp, updated_at: timestamp, deleted_at: null, ...pendingMeta(),
  };
  await db.expense_categories.put(row);
  scheduleSync();
  return { ok: true };
}

export async function saveSource(_: ActionState, form: FormData): Promise<ActionState> {
  const id = text(form, "id");
  const name = text(form, "name").trim();
  if (!name || name.length > 80) return { error: "Enter a source name" };
  const timestamp = nowIso();
  const existing = id ? await db.income_sources.get(id) : undefined;
  if (id && !existing) return { error: "Source not found" };
  const row: SourceRow = {
    id: id || uuid(), profile_id: DEFAULT_PROFILE_ID, name, sort_order: existing?.sort_order ?? 0,
    is_archived: existing?.is_archived ?? false, created_at: existing?.created_at ?? timestamp, updated_at: timestamp,
    deleted_at: null, ...pendingMeta(),
  };
  await db.income_sources.put(row);
  scheduleSync();
  return { ok: true };
}

export async function archiveEntity(table: "accounts" | "expense_categories" | "income_sources", id: string): Promise<void> {
  const timestamp = nowIso();
  if (table === "accounts") {
    const row = await db.accounts.get(id);
    if (row) await db.accounts.put({ ...row, is_archived: true, updated_at: timestamp, ...pendingMeta() });
  } else if (table === "expense_categories") {
    const row = await db.expense_categories.get(id);
    if (row) await db.expense_categories.put({ ...row, is_archived: true, updated_at: timestamp, ...pendingMeta() });
  } else {
    const row = await db.income_sources.get(id);
    if (row) await db.income_sources.put({ ...row, is_archived: true, updated_at: timestamp, ...pendingMeta() });
  }
  scheduleSync();
}
