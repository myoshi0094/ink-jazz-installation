"use client";

/** 会場で流す全画面の展示（/exhibit）。一覧で「会場の展示」に選んだ展示の筆で描く。選び直すと開いたままでも切り替わる */

import InkJazzInstallation from "./InkJazzInstallation";
import { useWorks } from "@/lib/ink/useWorks";
import { exhibitSettings } from "@/lib/ink/works";

export default function ExhibitHome() {
  const { state, ready } = useWorks();
  // 保存領域を読む前に初期の筆で描き始めないよう、読み終えてから始める
  if (!ready) return null;
  return <InkJazzInstallation settings={exhibitSettings(state)} />;
}
