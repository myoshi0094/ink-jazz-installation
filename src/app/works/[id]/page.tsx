import type { Metadata } from "next";
import WorkView from "@/components/WorkView";

export const metadata: Metadata = {
  title: "展示 — 墨と即興",
};

export default async function WorkPage({ params }: PageProps<"/works/[id]">) {
  const { id } = await params;
  return <WorkView id={id} />;
}
