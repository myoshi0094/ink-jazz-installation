import type { Metadata } from "next";
import BrushEditor from "@/components/BrushEditor";

export const metadata: Metadata = {
  title: "展示の編集 — 墨と即興",
};

/** /editor は新しい展示、/editor?id=… は保存した展示の編集 */
export default async function EditorPage({ searchParams }: PageProps<"/editor">) {
  const { id } = await searchParams;
  const workId = typeof id === "string" && id ? id : null;
  return <BrushEditor workId={workId} />;
}
