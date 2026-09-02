"use client";

import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Plus } from "lucide-react";
import { BottomSheet } from "@/components/bottom-sheet";
import { LoanForm } from "@/components/loan-form";
import { getAccounts, getLoanContactOptions, getSettings } from "@/lib/db/queries";

export function QuickLoanSheet() {
  const [open, setOpen] = useState(false);
  const accounts = useLiveQuery(() => getAccounts(), []);
  const contacts = useLiveQuery(() => getLoanContactOptions(), []);
  const settings = useLiveQuery(() => getSettings(), []);

  return (
    <>
      <button className="btn primary icon" onClick={() => setOpen(true)} aria-label="Add loan">
        <Plus />
      </button>
      <BottomSheet open={open} onClose={() => setOpen(false)} title="Add loan activity">
        {accounts && contacts && settings ? (
          <LoanForm accounts={accounts} contacts={contacts} settings={settings} onSaved={() => setOpen(false)} />
        ) : (
          <div className="muted small" style={{ padding: 20, textAlign: "center" }}>Loading…</div>
        )}
      </BottomSheet>
    </>
  );
}
