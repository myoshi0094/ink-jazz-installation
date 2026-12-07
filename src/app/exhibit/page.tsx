import type { Metadata } from "next";
import ExhibitHome from "@/components/ExhibitHome";

export const metadata: Metadata = {
  title: "墨と即興",
};

/** 会場で流す全画面の展示。一覧で「会場の展示」に選んだ展示の筆で描く */
export default function ExhibitPage() {
  return <ExhibitHome />;
}
