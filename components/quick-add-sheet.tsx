"use client";

import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Plus } from "lucide-react";
import { BottomSheet } from "@/components/bottom-sheet";
import { TransactionForm } from "@/components/transaction-form";
import { getAccounts, getCategories, getSettings, getSources } from "@/lib/db/queries";

export function QuickAddSheet({ type = "expense", navStyle = false }: { type?: "income" | "expense"; navStyle?: boolean }) {
  const [open, setOpen] = useState(false);
  const accounts = useLiveQuery(() => getAccounts(), []);
  const categories = useLiveQuery(() => getCategories(), []);
  const sources = useLiveQuery(() => getSources(), []);
  const settings = useLiveQuery(() => getSettings(), []);

  return (
    <>
      {navStyle ? (
        <button className="nav-item nav-add" onClick={() => setOpen(true)} aria-label={`Add ${type}`}>
          <span><Plus size={25} /></span>
          <span>Add</span>
        </button>
      ) : (
        <button className="btn primary icon" onClick={() => setOpen(true)} aria-label={`Add ${type}`}>
          <Plus />
        </button>
      )}
      <BottomSheet open={open} onClose={() => setOpen(false)} title={type === "income" ? "Add income" : "Add expense"}>
        {accounts && categories && sources && settings ? (
          <TransactionForm
            accounts={accounts}
            categories={categories}
            sources={sources}
            settings={settings}
            initialType={type}
            onSaved={() => setOpen(false)}
          />
        ) : (
          <div className="muted small" style={{ padding: 20, textAlign: "center" }}>Loading…</div>
        )}
      </BottomSheet>
    </>
  );
}
