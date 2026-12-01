import type { Metadata } from "next";
import { CallView } from "../../components/CallView";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return { title: `Call #${id}` };
}

export default async function CallPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CallView id={Number(id)} />;
}
