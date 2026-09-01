"use client";
import { useSearchParams } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { TransactionForm } from "@/components/transaction-form";
import { getAccounts, getCategories, getSettings, getSources, getTransactionForEdit } from "@/lib/db/queries";

export default function NewTransaction() {
  const params = useSearchParams();
  const id = params.get("id") ?? undefined;
  const editing = Boolean(id);
  const accounts = useLiveQuery(() => getAccounts(editing), [editing]);
  const categories = useLiveQuery(() => getCategories(editing), [editing]);
  const sources = useLiveQuery(() => getSources(editing), [editing]);
  const settings = useLiveQuery(() => getSettings(), []);
  const transaction = useLiveQuery(async () => (id ? getTransactionForEdit(id) : null), [id]);

  if (editing && transaction === null) {
    return (
      <header className="page-header">
        <div>
          <div className="eyebrow">Not found</div>
          <h1>Transaction not found</h1>
        </div>
      </header>
    );
  }
  if (!accounts || !categories || !sources || !settings || (editing && transaction === undefined)) return null;

  const returnTo = ["/transactions", "/expenses", "/income"].includes(params.get("returnTo") ?? "")
    ? params.get("returnTo") ?? undefined
    : undefined;

  return (
    <>
      <header className="page-header">
        <div>
          <div className="eyebrow">{editing ? "Edit entry" : "New entry"}</div>
          <h1>{editing ? "Edit transaction" : "Add transaction"}</h1>
          <p className="muted">{editing ? "Update the details and save your changes." : "Record it once. Balances and reports update automatically."}</p>
        </div>
      </header>
      <TransactionForm accounts={accounts} categories={categories} sources={sources} settings={settings} initialType={params.get("type") === "income" ? "income" : "expense"} transaction={transaction} returnTo={returnTo} />
    </>
  );
}
