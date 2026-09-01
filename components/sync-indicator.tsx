"use client";

import { useEffect, useState } from "react";
import { CloudOff, LoaderCircle, RefreshCw, Check } from "lucide-react";
import { getSyncState, subscribeSyncState, sync, type SyncState } from "@/lib/sync/sync-manager";

export function SyncIndicator() {
  const [state, setState] = useState<SyncState>(getSyncState);
  useEffect(() => subscribeSyncState(() => setState(getSyncState())), []);

  if (state.phase === "syncing") {
    return <span className="sync-indicator" title="Syncing…"><LoaderCircle size={15} className="animate-spin"/></span>;
  }
  if (state.phase === "error" || !state.online) {
    return (
      <span className="sync-indicator" title={state.lastError ?? "Offline"} onClick={() => void sync()} style={{ cursor: "pointer" }}>
        <CloudOff size={15}/>
        {state.pending > 0 && <span className="sync-badge">{state.pending}</span>}
      </span>
    );
  }
  if (state.pending > 0) {
    return (
      <span className="sync-indicator" title={`${state.pending} pending`} onClick={() => void sync()} style={{ cursor: "pointer" }}>
        <RefreshCw size={15}/>
        <span className="sync-badge">{state.pending}</span>
      </span>
    );
  }
  return <span className="sync-indicator synced" title="All synced"><Check size={15}/></span>;
}
