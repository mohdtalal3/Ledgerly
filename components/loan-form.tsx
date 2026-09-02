"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowDownLeft, ArrowUpRight, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { saveLoanEntry, type ActionState } from "@/lib/db/operations";
import type { Account, EditableLoanEntry, LoanContactSummary, Settings } from "@/lib/db/queries";

export function LoanForm({accounts,contacts,settings,entry,onSaved}:{accounts:Account[];contacts:LoanContactSummary[];settings:Settings;entry?:EditableLoanEntry|null;onSaved?:()=>void}){
  const editing=Boolean(entry);const[state,action,pending]=useActionState(saveLoanEntry,{} as ActionState);const[type,setType]=useState<"lend"|"repayment">(entry?.entry_type??"lend");const[contactId,setContactId]=useState(entry?.contact_id??"");const router=useRouter();
  useEffect(()=>{if(state.ok){toast.success(editing?"Loan entry updated":type==="lend"?"Loan recorded":"Repayment recorded");if(onSaved)onSaved();else{if(editing)router.push(contactId?`/loans?person=${contactId}`:"/loans");router.refresh();}}},[state.ok,type,editing,contactId,router,onSaved]);
  return <form action={action} className="card form-card form-grid two">
    {entry ? <input type="hidden" name="entryId" value={entry.id}/> : null}
    <div className="field span-2"><label>ENTRY TYPE</label>{editing?<><input type="hidden" name="entryType" value={type}/><select value={type} disabled><option value="lend">I gave money</option><option value="repayment">Money was returned</option></select></>:<select name="entryType" value={type} onChange={event=>setType(event.target.value as "lend"|"repayment")}><option value="lend">I gave money</option><option value="repayment">Money was returned</option></select>}</div>
    <div className="field"><label>CHOOSE PERSON</label><select name="contactId" value={contactId} onChange={event=>setContactId(event.target.value)}><option value="">Enter a new name instead</option>{contacts.map(contact=><option value={contact.id} key={contact.id}>{contact.name} · PKR {contact.outstandingPkr.toLocaleString()} due</option>)}</select></div>
    <div className="field"><label>{contactId?"PERSON SELECTED":"PERSON NAME"}</label><input name="personName" disabled={Boolean(contactId)} placeholder="e.g. Talal" autoComplete="off" required={!contactId}/></div>
    <div className="field"><label>AMOUNT</label><input name="amount" type="number" inputMode="decimal" min="0.01" step="0.01" defaultValue={entry?.original_amount} required/></div>
    <div className="field"><label>CURRENCY</label><select name="currency" defaultValue={entry?.original_currency??settings.default_currency}><option>PKR</option><option>USD</option></select></div>
    <div className="field"><label>{type==="lend"?"FROM ACCOUNT":"RETURNED TO"}</label><select name="accountId" required defaultValue={entry?.account_id??""}><option value="" disabled>Select account</option>{accounts.map(account=><option value={account.id} key={account.id}>{account.name} · {account.default_currency}</option>)}</select></div>
    <div className="field"><label>DATE</label><input name="date" type="date" defaultValue={entry?.entry_date??new Date().toISOString().slice(0,10)} required/></div>
    <div className="field"><label>USD → PKR RATE</label><input name="exchangeRate" type="number" min="0.000001" step="any" defaultValue={entry?.exchange_rate??settings.usd_to_pkr_rate} required/></div>
    <div className="field span-2"><label>NOTES</label><textarea name="notes" defaultValue={entry?.notes??""} placeholder="Optional reason or repayment details"/></div>
    {state.error&&<div className="form-message span-2">{state.error}</div>}
    <button className="btn primary span-2" disabled={pending}>{pending?<LoaderCircle className="animate-spin" size={18}/>:type==="lend"?<ArrowUpRight size={18}/>:<ArrowDownLeft size={18}/>} {editing?"Save loan changes":type==="lend"?"Record money given":"Record returned money"}</button>
  </form>;
}
