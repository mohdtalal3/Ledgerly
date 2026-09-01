"use client";
import { useSearchParams } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import Link from "next/link";
import { Download } from "lucide-react";
import { Pagination } from "@/components/pagination";
import { TransactionList } from "@/components/transaction-list";
import { QuickAddSheet } from "@/components/quick-add-sheet";
import { getAccounts, getTransactionsPage } from "@/lib/db/queries";

export default function Transactions() {
  const params = useSearchParams();
  const month = params.get("month") ?? new Date().toISOString().slice(0, 7);
  const search = params.get("search") ?? undefined;
  const type = params.get("type") ?? undefined;
  const account = params.get("account") ?? undefined;
  const page = Math.max(1, Number(params.get("page")) || 1);
  const ledger = useLiveQuery(() => getTransactionsPage({ month, search, type, accountId: account, page }), [month, search, type, account, page]);
  const accounts = useLiveQuery(() => getAccounts(true), []);
  if (!ledger || !accounts) return null;
  return (
    <>
      <header className="page-header"><div><div className="eyebrow">Complete ledger</div><h1>Transactions</h1><p className="muted">Every movement, in one searchable timeline.</p></div><QuickAddSheet/></header>
      <div className="toolbar"><form><input name="search" placeholder="Search…" defaultValue={search}/><input name="month" type="month" defaultValue={month}/><select name="account" aria-label="Account" defaultValue={account??""}><option value="">All accounts</option>{accounts.map(account=><option key={account.id} value={account.id}>{account.name}</option>)}</select><select name="type" defaultValue={type??""}><option value="">All types</option><option value="income">Income</option><option value="expense">Expense</option><option value="transfer_in">Transfers in</option><option value="transfer_out">Transfers out</option><option value="loan_out">Loans given</option><option value="loan_repayment">Loan repayments</option><option value="tax_payment">Tax payments</option></select><button className="btn">Apply</button></form><Link className="btn" href={`/api/export?month=${month}${account?`&account=${account}`:""}`}><Download size={16}/>CSV</Link></div>
      <TransactionList transactions={ledger.items} editable/><Pagination page={ledger.page} total={ledger.count} pathname="/transactions" query={{month,search,type,account}}/>
    </>
  );
}
