import type { Metadata, Viewport } from "next";
import { Toaster } from "sonner";
import { PwaRegistration } from "@/components/pwa";
import "./globals.css";

export const metadata:Metadata={title:{default:"Ledgerly",template:"%s · Ledgerly"},description:"A private, mobile-first personal finance tracker",applicationName:"Ledgerly",manifest:"/manifest.webmanifest",appleWebApp:{capable:true,title:"Ledgerly",statusBarStyle:"default"},icons:{icon:"/icons/icon-192.png",apple:"/icons/apple-touch-icon.png"}};
export const viewport:Viewport={themeColor:"#13795b",width:"device-width",initialScale:1,maximumScale:1};
export default function RootLayout({children}:{children:React.ReactNode}){return <html lang="en"><body>{children}<Toaster richColors position="top-center"/><PwaRegistration/></body></html>}
