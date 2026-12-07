import type { Metadata } from "next";
import AiInkDrawing from "@/components/AiInkDrawing";

export const metadata: Metadata = {
  title: "AI に描かせる — 墨と即興",
};

/**
 * /ai?brush=… で、使う筆（保存した展示）を指定できる。
 * /ai?id=… で、保存した AI の絵を開いて加筆を続けられる
 */
export default async function AiPage({ searchParams }: PageProps<"/ai">) {
  const { brush, id } = await searchParams;
  const pick = (v: string | string[] | undefined) => (typeof v === "string" && v ? v : null);
  return <AiInkDrawing initialBrushId={pick(brush)} workId={pick(id)} />;
}
