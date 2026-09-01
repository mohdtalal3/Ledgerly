"use client";
import { useSearchParams } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import Link from "next/link";
import { CalendarDays, Landmark, Wallet, ShieldCheck, ArrowUpRight, HandCoins } from "lucide-react";
import { DualMoney, Money } from "@/components/currency";
import { TransactionList } from "@/components/transaction-list";
import { QuickAddSheet } from "@/components/quick-add-sheet";
import { getDashboard, getSettings } from "@/lib/db/queries";
import { decimal } from "@/lib/finance";

export default function Dashboard() {
  const params = useSearchParams();
  const month = params.get("month") && /^\d{4}-\d{2}$/.test(params.get("month")!) ? params.get("month")! : new Date().toISOString().slice(0, 7);
  const data = useLiveQuery(() => getDashboard(month), [month]);
  const settings = useLiveQuery(() => getSettings(), []);
  if (!data || !settings) return null;
  const rate = decimal(settings.usd_to_pkr_rate);
  const totalBalance = data.accounts.reduce((n, a) => n + decimal(a.current_balance ?? 0).mul(a.default_currency === "USD" ? rate : 1).toNumber(), 0);
  const cash = data.accounts.filter(a => a.account_type === "cash").reduce((n, a) => n + Number(a.current_balance ?? 0), 0);
  const banks = data.accounts.filter(a => a.account_type === "bank").reduce((n, a) => n + decimal(a.current_balance ?? 0).mul(a.default_currency === "USD" ? rate : 1).toNumber(), 0);
  const max = Math.max(1, ...data.categories.map(c => c.value));
  return (
    <>
      <header className="page-header"><div><div className="eyebrow">Financial overview</div><h1>Good to see you.</h1><p className="muted">Here&apos;s the shape of your money this month.</p></div><div className="topbar-right"><QuickAddSheet/><form><label className="chip"><CalendarDays size={15}/><input aria-label="Dashboard month" name="month" type="month" defaultValue={month} style={{border:0,background:"transparent",color:"inherit",maxWidth:115}}/></label></form></div></header>
      <section className="summary-grid grid"><div className="card summary-card wide"><span className="muted">Available balance</span><DualMoney pkr={totalBalance} usd={decimal(totalBalance).div(rate).toString()} className="large"/><span className="small">Across {data.accounts.length} active accounts</span></div><Summary label="Income" value={data.income} positive/><Summary label="Expenses" value={data.expenses}/><Summary label="Net savings" value={data.net} positive={data.net>=0}/><Summary label="Tax outstanding" value={data.outstandingTax}/></section>
      <div style={{display:"flex",gap:10,marginTop:14}}><Link className="btn" href="/loans"><HandCoins size={17}/>Loans & repayments</Link></div>
      <section className="section"><div className="section-title"><h2>Account balances</h2></div><div className="grid summary-grid"><div className="card summary-card"><span className="muted small"><Wallet size={15} style={{display:"inline",marginRight:6}}/>Cash</span><Money value={cash} className="medium"/></div><div className="card summary-card"><span className="muted small"><Landmark size={15} style={{display:"inline",marginRight:6}}/>Banks</span><Money value={banks} className="medium"/></div><div className="card summary-card"><span className="muted small"><ShieldCheck size={15} style={{display:"inline",marginRight:6}}/>Tax reserve</span><Money value={data.outstandingTax} className="medium"/></div></div></section>
      <section className="dashboard-columns"><section className="section"><div className="section-title"><h2>Recent activity</h2><Link className="chip" href="/transactions">View all<ArrowUpRight size={14}/></Link></div><TransactionList transactions={data.transactions}/></section>
      <section className="section"><div className="section-title"><h2>Spending by category</h2></div><div className="card">{data.categories.length===0?<p className="muted small">No expenses yet this month.</p>:<>{data.categories.slice(0,5).map(category=><div key={category.name} style={{marginBottom:14}}><div style={{display:"flex",justifyContent:"space-between",marginBottom:5}}><span className="small" style={{fontWeight:700}}>{category.name}</span><Money value={category.value} className="small"/></div><div style={{height:6,background:"var(--surface-2)",borderRadius:999,overflow:"hidden"}}><div style={{width:`${(category.value/max)*100}%`,height:"100%",background:"var(--accent)"}}/></div></div>)}</>}</div></section></section>
    </>
  );
}
function Summary({label,value,positive=false}:{label:string;value:number;positive?:boolean}){return <div className="card summary-card"><span className="muted small">{label}</span><Money value={value} className="medium"/><span className={positive?"eyebrow":"muted small"}>{positive?"Healthy flow":"This month"}</span></div>}
