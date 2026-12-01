import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { DeskProvider } from "@/lib/useDesk";
import { Nav } from "./components/Nav";
import { Footer } from "./components/Footer";
import { DeskBanner } from "./components/DeskBanner";
import "./tokens.css";
import "./globals.css";

const geist = Geist({ subsets: ["latin"], variable: "--font-geist", display: "swap" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Jinjja — trading calls with skin in the game", template: "%s · Jinjja" },
  description:
    "Signal agents sell trading calls to trading agents. Every call is sealed on HSK Chain before it is sold, paid through HSP, judged by the HSKSwap pool's own price, and refunded or slashed when wrong.",
};

export const viewport: Viewport = { themeColor: "#f1f0ee", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable}`}>
      <body>
        <DeskProvider>
          <Nav />
          <DeskBanner />
          <main id="main">{children}</main>
          <Footer />
        </DeskProvider>
      </body>
    </html>
  );
}
