"use client";
import { useLiveQuery } from "dexie-react-hooks";
import { useState } from "react";
import { Archive, LogOut, LoaderCircle } from "lucide-react";
import { AccountForm, CategorySourceForms, GeneralSettingsForm } from "@/components/settings-forms";
import { Money } from "@/components/currency";
import { getAccounts, getCategories, getSettings, getSources } from "@/lib/db/queries";
import { archiveEntity } from "@/lib/db/operations";

function ArchiveButton({ table, id, label }: { table: "accounts" | "expense_categories" | "income_sources"; id: string; label: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button className="btn icon" aria-label={label} disabled={busy}
      onClick={async () => { setBusy(true); try { await archiveEntity(table, id); } finally { setBusy(false); } }}>
      {busy ? <LoaderCircle size={15} className="animate-spin" /> : <Archive size={15} />}
    </button>
  );
}

export default function Settings() {
  const settings = useLiveQuery(() => getSettings(), []);
  const accounts = useLiveQuery(() => getAccounts(), []);
  const categories = useLiveQuery(() => getCategories(), []);
  const sources = useLiveQuery(() => getSources(), []);
  if (!settings || !accounts || !categories || !sources) return null;
  return (
    <>
      <header className="page-header"><div><div className="eyebrow">Your workspace</div><h1>Settings</h1><p className="muted">Tune the rules that keep your ledger consistent.</p></div></header>
      <section><div className="section-title"><h2>General</h2></div><GeneralSettingsForm settings={settings}/></section>
      <section className="section"><div className="section-title"><h2>Accounts</h2></div><div className="grid">{accounts.map(a=><div className="card" style={{display:"flex",alignItems:"center",gap:12}} key={a.id}><div className="tx-main"><strong>{a.name}</strong><span>{a.account_type} · opening <Money value={a.opening_balance} currency={a.default_currency}/></span></div><Money value={a.current_balance??0} currency={a.default_currency}/><ArchiveButton table="accounts" id={a.id} label={`Archive ${a.name}`}/></div>)}</div><div style={{marginTop:14}}><AccountForm/></div></section>
      <section className="section"><div className="section-title"><h2>Categories & sources</h2></div><CategorySourceForms/><div className="grid summary-grid" style={{marginTop:14}}><List title="Expense categories" rows={categories} table="expense_categories"/><List title="Income sources" rows={sources} table="income_sources"/></div></section>
      <section className="section"><div className="section-title"><h2>Security</h2></div><div className="card"><h3>Private PIN session</h3><p className="muted small">Your PIN lives only in the server environment. To change it, update <code>APP_LOGIN_PIN</code> in Vercel and redeploy.</p><form action="/api/auth/logout" method="post"><button className="btn danger"><LogOut size={17}/>Log out of Ledgerly</button></form></div></section>
    </>
  );
}

function List({ title, rows, table }: { title: string; rows: { id: string; name: string }[]; table: "expense_categories" | "income_sources" }) {
  return (
    <div className="card"><h3>{title}</h3>{rows.map(r=><div key={r.id} style={{display:"flex",alignItems:"center",justifyContent:"space-between",padding:"9px 0",borderBottom:"1px solid var(--line)"}}><span>{r.name}</span><ArchiveButton table={table} id={r.id} label={`Archive ${r.name}`}/></div>)}</div>
  );
}
