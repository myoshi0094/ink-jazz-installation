import type { Metadata } from "next";
import WorksList from "@/components/WorksList";

export const metadata: Metadata = {
  title: "展示一覧 — 墨と即興",
};

/** トップページは保存した展示の一覧。会場で流す全画面の展示は /exhibit */
export default function Home() {
  return <WorksList />;
}
