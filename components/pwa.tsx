"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import { initSync } from "@/lib/sync/sync-manager";

export function PwaRegistration() {
  useEffect(() => {
    initSync();
    if (!("serviceWorker" in navigator)) return;
    const register = () => navigator.serviceWorker.register("/sw.js").catch(() => {});
    register();
    let refreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });
    const onUpdateFound = () => {
      const registration = navigator.serviceWorker.controller;
      if (registration) toast.info("Update available", { description: "Reloading to apply the latest version." });
    };
    navigator.serviceWorker.addEventListener("message", onUpdateFound);
    return () => navigator.serviceWorker.removeEventListener("message", onUpdateFound);
  }, []);
  return null;
}
