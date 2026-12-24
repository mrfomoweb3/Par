import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Toaster } from "@/components/Toaster";

export const metadata: Metadata = {
  title: "Par · keeps your dollars at par",
  description:
    "An autonomous AI treasurer on Stellar. It watches every dollar you hold, exits a stablecoin depeg in seconds, and can never steal your money.",
  icons: { icon: "/brand/Par-symbol.svg" },
};

export const viewport: Viewport = {
  themeColor: "#000000",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-dvh bg-ink text-paper" suppressHydrationWarning>
        {children}
        <Toaster />
      </body>
    </html>
  );
}
