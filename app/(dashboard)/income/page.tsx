"use client";
import { useSearchParams } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { Money } from "@/components/currency";
import { Pagination } from "@/components/pagination";
import { TransactionList } from "@/components/transaction-list";
import { QuickAddSheet } from "@/components/quick-add-sheet";
import { getAccounts, getPeriodSummary, getTransactionsPage } from "@/lib/db/queries";

export default function Income() {
  const params = useSearchParams();
  const month = params.get("month") ?? new Date().toISOString().slice(0, 7);
  const page = Math.max(1, Number(params.get("page")) || 1);
  const search = params.get("search") ?? undefined;
  const account = params.get("account") ?? undefined;
  const ledger = useLiveQuery(() => getTransactionsPage({ type: "income", month, search, accountId: account, page }), [month, search, account, page]);
  const summary = useLiveQuery(() => getPeriodSummary(month), [month]);
  const accounts = useLiveQuery(() => getAccounts(true), []);
  if (!ledger || !summary || !accounts) return null;
  return (
    <>
      <header className="page-header"><div><div className="eyebrow">Money in</div><h1>Income</h1><p className="muted">Gross earnings, sources and tax-ready records.</p></div><QuickAddSheet type="income"/></header>
      <div className="grid summary-grid"><div className="card summary-card wide"><span className="muted">Income this period</span><Money value={summary.income} className="large"/><span className="small">{summary.incomeCount} entries</span></div><div className="card summary-card"><span className="muted small">Average entry</span><Money value={summary.incomeCount?summary.income/summary.incomeCount:0} className="medium"/></div><div className="card summary-card"><span className="muted small">Largest entry</span><Money value={summary.incomeMax} className="medium"/></div></div>
      <div className="section toolbar"><form><input aria-label="Search income" name="search" placeholder="Search income…" defaultValue={search}/><input aria-label="Month" name="month" type="month" defaultValue={month}/><select name="account" aria-label="Account" defaultValue={account??""}><option value="">All accounts</option>{accounts.map(account=><option key={account.id} value={account.id}>{account.name}</option>)}</select><button className="btn">Filter</button></form></div>
      <TransactionList transactions={ledger.items} editable editReturnTo="/income"/><Pagination page={ledger.page} total={ledger.count} pathname="/income" query={{month,search,account}}/>
    </>
  );
}
