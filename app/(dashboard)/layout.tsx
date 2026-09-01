import{Suspense}from"react";import {Navigation} from "@/components/navigation";
export default function DashboardLayout({children}:{children:React.ReactNode}){return <div className="app-shell"><Navigation/><main className="main-content"><Suspense>{children}</Suspense></main></div>}
