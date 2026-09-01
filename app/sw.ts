/// <reference lib="webworker" />
import { defaultCache } from "@serwist/next/worker";
import type { PrecacheEntry, SerwistGlobalConfig } from "serwist";
import { Serwist } from "serwist";

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

const APP_ROUTES = [
  "/dashboard",
  "/income",
  "/expenses",
  "/transactions",
  "/transactions/new",
  "/transfers",
  "/loans",
  "/tax",
  "/reports",
  "/settings",
];

const serwist = new Serwist({
  precacheEntries: [...(self.__SW_MANIFEST ?? []), ...APP_ROUTES],
  skipWaiting: false,
  clientsClaim: true,
  navigationPreload: false,
  runtimeCaching: defaultCache,
  fallbacks: {
    entries: [
      {
        url: "/dashboard",
        matcher: ({ request }) => request.mode === "navigate",
      },
    ],
  },
});

self.addEventListener("message", (event) => {
  if (event.data && typeof event.data === "object" && "action" in event.data && event.data.action === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

serwist.addEventListeners();
