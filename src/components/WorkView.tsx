"use client";

/**
 * 保存した作品の詳細。展示はその筆で自動に描く全画面の展示を流し、
 * AI の絵は紙の上に一筆ずつ描いていく様子（加筆も含む）を見せる。
 * マウスを動かすと隅に操作が現れ、しばらく動かさないと消える（展示の邪魔をしない）。
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import AiArtworkView from "./AiArtworkView";
import type { AiArt } from "@/lib/ink/artwork";
import type { HandDrawing } from "@/lib/ink/handDrawing";
import InkJazzInstallation, { IGNORE_PRESENCE_ATTR } from "./InkJazzInstallation";
import { matchPreset } from "@/lib/ink/settings";
import { commitWorks, readWorks, useWorks } from "@/lib/ink/useWorks";
import { findWork, setExhibit } from "@/lib/ink/works";
import styles from "./WorkView.module.css";

const HIDE_AFTER_MS = 3000;

interface AiView {
  key: string;
  art: AiArt;
  additions: HandDrawing | null;
}


export default function WorkView({ id }: { id: string }) {
  const { state, ready } = useWorks();
  const work = findWork(state, id);
  const [controls, setControls] = useState(true);
  const [playKey, setPlayKey] = useState(0);
  // AI の絵は、中身が変わった時だけ描き直す。操作の表示・非表示や、別の作品の保存で画面が描き直されても、
  // 同じ絵なら同じオブジェクトを渡して、描いている途中から最初に戻らないようにする
  // 中身が変わると更新時刻も変わるので、id と更新時刻で同じ絵かを見分ける（中身を毎回文字列にすると重い）
  const aiKey = work?.kind === "ai" && work.ai ? `${work.id}:${work.updatedAt}` : null;
  const [aiView, setAiView] = useState<AiView | null>(null);
  if ((aiView?.key ?? null) !== aiKey) {
    setAiView(aiKey && work?.ai ? { key: aiKey, art: { ...work.ai, settings: work.settings }, additions: work.drawing } : null);
  }

  useEffect(() => {
    let timer = setTimeout(() => setControls(false), HIDE_AFTER_MS);
    const wake = () => {
      setControls(true);
      clearTimeout(timer);
      timer = setTimeout(() => setControls(false), HIDE_AFTER_MS);
    };
    window.addEventListener("pointermove", wake, { passive: true });
    window.addEventListener("pointerdown", wake, { passive: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", wake);
      window.removeEventListener("pointerdown", wake);
    };
  }, []);

  if (!ready) return null;

  if (!work) {
    return (
      <main className={styles.missing}>
        <p>この展示は見つかりませんでした。削除された可能性があります。</p>
        <Link href="/">展示一覧へ</Link>
      </main>
    );
  }

  const preset = matchPreset(work.settings);
  const isExhibit = state.exhibitId === work.id;

  if (work.kind === "ai" && work.ai && aiView) {
    return (
      <>
        <AiArtworkView
          workId={work.id}
          art={aiView.art}
          additions={aiView.additions}
          playKey={playKey}
        />
        <nav className={`${styles.bar} ${controls ? "" : styles.hidden}`} aria-label="作品の操作">
          <div className={styles.title}>
            <strong>{work.name}</strong>
            <span>
              AI の絵 ・ {work.ai.brushLabel || (preset ? preset.name : "調整した筆")}
              {work.ai.music ? ` ・ ♪ ${work.ai.music.name}` : ""}
            </span>
          </div>
          <Link href="/">一覧へ</Link>
          <Link href={`/ai?id=${work.id}`}>加筆する</Link>
          <button type="button" onClick={() => setPlayKey((k) => k + 1)}>
            {work.ai.music ? "曲と一緒に描く" : "もう一度描く"}
          </button>
        </nav>
      </>
    );
  }

  return (
    <>
      <InkJazzInstallation settings={work.settings} showCursor={controls} />
      <nav
        className={`${styles.bar} ${controls ? "" : styles.hidden}`}
        aria-label="展示の操作"
        {...{ [IGNORE_PRESENCE_ATTR]: "" }}
      >
        <div className={styles.title}>
          <strong>{work.name}</strong>
          <span>{preset ? preset.name : "調整した筆"}</span>
        </div>
        <Link href="/">一覧へ</Link>
        <Link href={`/editor?id=${work.id}`}>編集する</Link>
        {isExhibit ? (
          <span className={styles.badge}>会場で展示中</span>
        ) : (
          <button type="button" onClick={() => commitWorks(setExhibit(readWorks(), work.id))}>
            会場の展示にする
          </button>
        )}
      </nav>
    </>
  );
}
