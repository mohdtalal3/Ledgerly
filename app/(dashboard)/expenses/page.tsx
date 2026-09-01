"use client";
import { useSearchParams } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { Money } from "@/components/currency";
import { Pagination } from "@/components/pagination";
import { TransactionList } from "@/components/transaction-list";
import { QuickAddSheet } from "@/components/quick-add-sheet";
import { getAccounts, getPeriodSummary, getTransactionsPage } from "@/lib/db/queries";

export default function Expenses() {
  const params = useSearchParams();
  const month = params.get("month") ?? new Date().toISOString().slice(0, 7);
  const page = Math.max(1, Number(params.get("page")) || 1);
  const search = params.get("search") ?? undefined;
  const account = params.get("account") ?? undefined;
  const includeSalary = params.get("includeSalary") === "1";
  const ledger = useLiveQuery(() => getTransactionsPage({ type: "expense", month, search, accountId: account, page, includeSalaryExpenses: includeSalary }), [month, search, account, page, includeSalary]);
  const summary = useLiveQuery(() => getPeriodSummary(month, { includeSalaryExpenses: includeSalary }), [month, includeSalary]);
  const accounts = useLiveQuery(() => getAccounts(true), []);
  if (!ledger || !summary || !accounts) return null;
  return (
    <>
      <header className="page-header"><div><div className="eyebrow">Money out</div><h1>Expenses</h1><p className="muted">See where your money goes without the noise.</p></div><QuickAddSheet type="expense"/></header>
      <div className="grid summary-grid"><div className="card summary-card wide"><span className="muted">Spent this period</span><Money value={summary.expenses} className="large"/><span className="small">{summary.expenseCount} payments</span></div><div className="card summary-card"><span className="muted small">Daily average</span><Money value={summary.expenses/Math.max(1,new Date().getDate())} className="medium"/></div><div className="card summary-card"><span className="muted small">Largest expense</span><Money value={summary.expenseMax} className="medium"/></div></div>
      <div className="section toolbar"><form><input aria-label="Search expenses" name="search" placeholder="Search expenses…" defaultValue={search}/><input aria-label="Month" name="month" type="month" defaultValue={month}/><select name="account" aria-label="Account" defaultValue={account??""}><option value="">All accounts</option>{accounts.map(account=><option key={account.id} value={account.id}>{account.name}</option>)}</select><label className="check"><input type="checkbox" name="includeSalary" value="1" defaultChecked={includeSalary}/>Include Salary</label><button className="btn">Filter</button></form></div>
      <TransactionList transactions={ledger.items} editable editReturnTo="/expenses"/><Pagination page={ledger.page} total={ledger.count} pathname="/expenses" query={{month,search,account,includeSalary:includeSalary?"1":undefined}}/>
    </>
  );
}
