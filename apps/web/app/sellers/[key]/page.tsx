import type { Metadata } from "next";
import { personaName } from "@/lib/personas";
import { replaySummary } from "@/lib/replay";
import { SellerProfile } from "../../components/SellerProfile";

export async function generateMetadata({ params }: { params: Promise<{ key: string }> }): Promise<Metadata> {
  const { key } = await params;
  return { title: personaName(key) };
}

export default async function SellerPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const r = replaySummary();
  return <SellerProfile sellerKey={key} replay={r.sellers.find((s) => s.seller === key)} hours={r.hours} />;
}
