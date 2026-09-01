"use client";
import { useSearchParams } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { Pagination } from "@/components/pagination";
import { TransactionList } from "@/components/transaction-list";
import { TransferForm } from "@/components/transfer-form";
import { getAccounts, getSettings, getTransactionsPage } from "@/lib/db/queries";

export default function Transfers(){const params=useSearchParams();const page=Math.max(1,Number(params.get("page"))||1);const accounts=useLiveQuery(()=>getAccounts(),[]);const settings=useLiveQuery(()=>getSettings(),[]);const ledger=useLiveQuery(()=>getTransactionsPage({type:"transfer_out",page}),[page]);if(!accounts||!settings||!ledger)return null;return <><header className="page-header"><div><div className="eyebrow">Between accounts</div><h1>Transfer money</h1><p className="muted">Moves balances without inflating income or spending.</p></div></header><TransferForm accounts={accounts} settings={settings}/><section className="section"><div className="section-title"><h2>Transfer history</h2><span className="muted small">{ledger.count} total</span></div><TransactionList transactions={ledger.items}/><Pagination page={ledger.page} total={ledger.count} pathname="/transfers"/></section></>}
