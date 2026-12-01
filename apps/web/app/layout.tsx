import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { DeskProvider } from "@/lib/useDesk";
import { Nav } from "./components/Nav";
import { Footer } from "./components/Footer";
import { DeskBanner } from "./components/DeskBanner";
import "./tokens.css";
import "./globals.css";

// Self-hosted, as in the v05-final hero: General Sans for type, Geist Mono for real data only,
// and a two-glyph Pretendard subset for 진짜.
const generalSans = localFont({
  src: [
    { path: "../public/fonts/GeneralSans-Regular.woff2", weight: "400", style: "normal" },
    { path: "../public/fonts/GeneralSans-Medium.woff2", weight: "500", style: "normal" },
    { path: "../public/fonts/GeneralSans-Semibold.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-general",
  display: "swap",
});
const geistMono = localFont({
  src: [
    { path: "../public/fonts/GeistMono-Regular.woff2", weight: "400", style: "normal" },
    { path: "../public/fonts/GeistMono-Medium.woff2", weight: "500", style: "normal" },
  ],
  variable: "--font-geist-mono",
  display: "swap",
});
const pretendard = localFont({
  src: [{ path: "../public/fonts/Pretendard-Jinjja.woff", weight: "500", style: "normal" }],
  variable: "--font-pretendard",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
});

export const metadata: Metadata = {
  title: { default: "Jinjja · The pool decides who was right", template: "%s · Jinjja" },
  description: "Sealed trading calls, sold through HSP and judged by the HSKSwap pool's own time-weighted price. Wrong calls are refunded or paid from the seller's bond.",
};

export const viewport: Viewport = { themeColor: "#f6f3f1", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${generalSans.variable} ${geistMono.variable} ${pretendard.variable}`}>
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
