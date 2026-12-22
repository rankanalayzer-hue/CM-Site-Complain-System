import type { Metadata, Viewport } from "next";
import ServiceWorkerRegister from "@/components/ServiceWorkerRegister";
import "./globals.css";

export const metadata: Metadata = {
  title: "Internal Complaint Management System",
  description: "Internal site complaint management system",
  applicationName: "Internal Complaint Management System",
  manifest: "/manifest.webmanifest",
  robots: { index: false, follow: false },
  // iPhone: "Add to Home Screen" opens as a standalone app, which iOS requires for Web Push.
  appleWebApp: { capable: true, title: "Complaints", statusBarStyle: "default" },
  icons: {
    icon: [{ url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#12263f" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <ServiceWorkerRegister />
        {children}
      </body>
    </html>
  );
}
