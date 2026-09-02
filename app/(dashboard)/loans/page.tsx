"use client";
import { useSearchParams } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { useState } from "react";
import Link from "next/link";
import { HandCoins, Pencil, Search, Trash2, LoaderCircle } from "lucide-react";
import { deleteLoanEntry } from "@/lib/db/operations";
import { LoanForm } from "@/components/loan-form";
import { QuickLoanSheet } from "@/components/quick-loan-sheet";
import { BottomSheet } from "@/components/bottom-sheet";
import { Money } from "@/components/currency";
import { Pagination } from "@/components/pagination";
import { getAccounts, getLoanContactOptions, getLoanContacts, getLoanEntries, getLoanEntryForEdit, getLoanSummary, getSettings } from "@/lib/db/queries";

function DeleteLoanButton({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button className="tx-action delete" type="button" disabled={busy}
      onClick={async () => { setBusy(true); try { await deleteLoanEntry(id); } finally { setBusy(false); } }}>
      {busy ? <LoaderCircle size={12} className="animate-spin" /> : <Trash2 size={12} />}Delete
    </button>
  );
}

export default function Loans() {
  const params = useSearchParams();
  const search = params.get("search") ?? undefined;
  const person = params.get("person") ?? undefined;
  const edit = params.get("edit") ?? undefined;
  const editing = Boolean(edit);
  const peoplePage = Math.max(1, Number(params.get("peoplePage")) || 1);
  const activityPage = Math.max(1, Number(params.get("activityPage")) || 1);
  const accounts = useLiveQuery(() => getAccounts(editing), [editing]);
  const contacts = useLiveQuery(() => getLoanContacts(search, peoplePage), [search, peoplePage]);
  const contactOptions = useLiveQuery(() => getLoanContactOptions(), []);
  const settings = useLiveQuery(() => getSettings(), []);
  const entries = useLiveQuery(() => getLoanEntries(person, activityPage), [person, activityPage]);
  const summary = useLiveQuery(() => getLoanSummary(), []);
  const editEntry = useLiveQuery(async () => (edit ? getLoanEntryForEdit(edit) : null), [edit]);
  if (!accounts || !contacts || !contactOptions || !settings || !entries || !summary) return null;
  if (editing && editEntry === null) return <header className="page-header"><div><div className="eyebrow">Not found</div><h1>Loan entry not found</h1></div></header>;
  if (editing && editEntry === undefined) return null;
  const cancelHref = person ? `/loans?person=${person}` : "/loans";
  return (
    <>
      <header className="page-header"><div><div className="eyebrow">Money owed to you</div><h1>Loans</h1><p className="muted">Track what you gave each person and every payment returned.</p></div><QuickLoanSheet/></header>
      <section className="grid summary-grid"><div className="card summary-card wide"><span className="muted">Still outstanding</span><Money value={summary.outstanding} className="large"/><span className="small">Across {summary.peopleWithBalance} people</span></div><div className="card summary-card"><span className="muted small">Total lent</span><Money value={summary.totalLent} className="medium"/></div><div className="card summary-card"><span className="muted small">Returned</span><Money value={summary.totalReturned} className="medium"/></div></section>
      {editing && editEntry && <BottomSheet open={true} onClose={()=>{window.location.href=cancelHref}} title="Edit loan activity"><LoanForm accounts={accounts} contacts={contactOptions} settings={settings} entry={editEntry} onSaved={()=>{window.location.href=cancelHref}}/></BottomSheet>}
      <section className="section"><div className="section-title"><h2>People</h2><span className="muted small">{contacts.count} found</span></div><div className="toolbar"><form><input name="search" placeholder="Search a person…" defaultValue={search}/><button className="btn"><Search size={16}/>Search</button></form></div><div className="grid summary-grid">{contacts.items.map(contact=><Link href={`/loans?person=${contact.id}`} className="card" key={contact.id}><div style={{display:"flex",justifyContent:"space-between",gap:12}}><span className="account-icon"><HandCoins size={18}/></span><span className="chip">{contact.entryCount} entries</span></div><h3>{contact.name}</h3><p className="muted small">Outstanding</p><Money value={contact.outstandingPkr} className="medium"/><div className="muted small" style={{marginTop:12}}>Gave <Money value={contact.totalLentPkr}/> · Returned <Money value={contact.totalReturnedPkr}/></div></Link>)}{!contacts.items.length&&<div className="card empty span-2">No matching people found.</div>}</div><Pagination page={contacts.page} total={contacts.count} pathname="/loans" pageParam="peoplePage" query={{search,person,activityPage:String(activityPage)}}/></section>
      <section className="section"><div className="section-title"><h2>{person?"Person history":"Recent loan activity"}</h2>{person&&<Link className="chip" href="/loans">Show everyone</Link>}</div><div className="card transaction-list">{entries.items.map(entry=>{const returned=entry.entry_type==="repayment";const editHref=`/loans?edit=${entry.id}${person?`&person=${person}`:""}`;return <article className="transaction-row" key={entry.id}><span className="tx-icon"><HandCoins size={18}/></span><div className="tx-main"><strong>{entry.loan_contacts.name}</strong><span>{returned?"Returned to":"Given from"} {entry.transactions?.accounts?.name??"account"} · {entry.entry_date}</span></div><div className={`tx-value ${returned?"credit":""}`}>{returned?"+":"−"}<Money value={entry.original_amount} currency={entry.original_currency}/><div className="tx-actions"><Link className="tx-action edit" href={editHref}><Pencil size={12}/>Edit</Link><DeleteLoanButton id={entry.id}/></div></div></article>})}{!entries.items.length&&<div className="empty">No loan activity yet.</div>}</div><Pagination page={entries.page} total={entries.count} pathname="/loans" pageParam="activityPage" query={{search,person,peoplePage:String(peoplePage)}}/></section>
    </>
  );
}
