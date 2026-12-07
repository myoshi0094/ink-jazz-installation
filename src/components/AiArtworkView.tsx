"use client";

/**
 * 保存した AI の絵を、紙の上に一筆ずつ描いていく様子として見せる。
 * AI の筆運びを描き終えると、その上の加筆（筆と消しゴム）を描いた順に描き直す。
 * 曲に合わせた絵は、まず描き上がった絵を見せ、押すと曲と一緒に最初から描く（ブラウザは押すまで音を出せない）。
 */

import { useEffect, useRef, useState } from "react";
import { artSize, createArtworkPlayer, type AiArt } from "@/lib/ink/artwork";
import type { HandDrawing } from "@/lib/ink/handDrawing";
import { isAutoplayBlocked, runPlayback } from "@/lib/ink/playback";
import { ASPECTS } from "@/lib/ink/strokes";
import { getAudio } from "@/lib/media";
import styles from "./AiArtworkView.module.css";

export default function AiArtworkView({
  workId,
  art,
  additions,
  playKey,
}: {
  workId: string;
  art: AiArt;
  additions: HandDrawing | null;
  /** 変えると最初から描き直す（曲に合わせた絵は曲と一緒に） */
  playKey: number;
}) {
  const inkRef = useRef<HTMLCanvasElement>(null);
  const paperRef = useRef<HTMLCanvasElement>(null);
  /** 曲に合わせた絵の曲（IndexedDB から読む） */
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  /** 曲と一緒に描き始めたか。始めるまでは描き上がった絵を見せる */
  const [started, setStarted] = useState(false);
  const [blocked, setBlocked] = useState(false);
  /** 押すたびに増やして、再生をやり直す */
  const [attempt, setAttempt] = useState(0);
  const withMusic = !!art.music;

  useEffect(() => {
    if (!art.music) return;
    let url: string | null = null;
    let cancelled = false;
    void getAudio(workId).then((a) => {
      if (cancelled || !a) return;
      url = URL.createObjectURL(a.blob);
      setAudioUrl(url);
    });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [workId, art.music]);

  // 上の「もう一度描く」は、曲に合わせた絵では曲と一緒に描き始める合図
  const [lastKey, setLastKey] = useState(playKey);
  if (playKey !== lastKey) {
    setLastKey(playKey);
    if (withMusic) setStarted(true);
  }

  useEffect(() => {
    const ink = inkRef.current;
    const paper = paperRef.current;
    const ctx = ink?.getContext("2d");
    if (!ink || !paper || !ctx) return;
    const { width, height } = artSize(art.aspect);
    ink.width = width;
    ink.height = height;
    const player = createArtworkPlayer({ ctx, paper, art, additions });
    // 曲に合わせた絵は、始めるまで描き上がった絵を見せておく
    if (withMusic && !started) {
      player.finish();
      return;
    }
    let audio: HTMLAudioElement | null = null;
    let stop: (() => void) | null = null;
    let cancelled = false;
    if (withMusic && audioUrl) {
      audio = new Audio(audioUrl);
      const a = audio;
      a.play()
        .then(() => {
          // 再生が始まるまでに描き直しになっていたら、この再生は使わない
          if (cancelled) return a.pause();
          setBlocked(false);
          stop = runPlayback({ player, audio: a });
        })
        .catch((err: unknown) => {
          // 自動再生を止められた時だけ、押して始めてもらう（描き直しで中断した時は何もしない）
          if (!cancelled && isAutoplayBlocked(err)) setBlocked(true);
        });
    } else {
      stop = runPlayback({ player });
    }
    return () => {
      cancelled = true;
      stop?.();
      audio?.pause();
    };
  }, [art, additions, playKey, withMusic, started, audioUrl, attempt]);

  const { width, height } = ASPECTS[art.aspect];
  return (
    <main className={styles.root}>
      <div className={styles.stage} style={{ aspectRatio: `${width} / ${height}`, ["--ratio" as string]: width / height }}>
        <canvas ref={inkRef} className={styles.canvas} />
        <canvas ref={paperRef} className={`${styles.canvas} ${styles.paper}`} />
        {withMusic && (!started || blocked) ? (
          <button
            type="button"
            className={styles.play}
            onClick={() => {
              setBlocked(false);
              setStarted(true);
              setAttempt((n) => n + 1);
            }}
          >
            ▶ 曲と一緒に見る
            <small>♪ {art.music?.name}{audioUrl ? "" : "（曲が見つからない時は、曲の時刻どおりに無音で描きます）"}</small>
          </button>
        ) : null}
      </div>
    </main>
  );
}
