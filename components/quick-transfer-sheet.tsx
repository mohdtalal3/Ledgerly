"use client";

import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Plus } from "lucide-react";
import { BottomSheet } from "@/components/bottom-sheet";
import { TransferForm } from "@/components/transfer-form";
import { getAccounts, getSettings } from "@/lib/db/queries";

export function QuickTransferSheet() {
  const [open, setOpen] = useState(false);
  const accounts = useLiveQuery(() => getAccounts(), []);
  const settings = useLiveQuery(() => getSettings(), []);

  return (
    <>
      <button className="btn primary icon" onClick={() => setOpen(true)} aria-label="Add transfer">
        <Plus />
      </button>
      <BottomSheet open={open} onClose={() => setOpen(false)} title="Transfer money">
        {accounts && settings ? (
          <TransferForm accounts={accounts} settings={settings} onSaved={() => setOpen(false)} />
        ) : (
          <div className="muted small" style={{ padding: 20, textAlign: "center" }}>Loading…</div>
        )}
      </BottomSheet>
    </>
  );
}
