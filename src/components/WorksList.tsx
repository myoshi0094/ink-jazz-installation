"use client";

/** 保存した展示の一覧（トップページ）。開く・編集・会場の展示にする・削除ができる */

import Link from "next/link";
import { useState } from "react";
import { matchPreset } from "@/lib/ink/settings";
import { commitWorks, readWorks, useWorks } from "@/lib/ink/useWorks";
import { deleteWork, setExhibit, type Work } from "@/lib/ink/works";
import { deleteAudio } from "@/lib/media";
import styles from "./WorksList.module.css";

const formatDate = (ms: number) =>
  ms
    ? new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short" }).format(new Date(ms))
    : "";

export default function WorksList() {
  const { state, ready } = useWorks();
  /** 削除の確認中の展示 */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const commit = (ok: boolean) => setError(ok ? null : "保存領域に書き込めませんでした");

  const remove = (w: Work) => {
    const ok = commitWorks(deleteWork(readWorks(), w.id));
    // 曲に合わせた絵なら、別に保存した曲も消す
    if (ok && w.ai?.music) void deleteAudio(w.id);
    commit(ok);
    setConfirming(null);
  };

  return (
    <main className={styles.root}>
      <header className={styles.header}>
        <div>
          <h1>展示一覧</h1>
          <p>保存した展示と AI の絵です。展示のうち「会場の展示」に選んだものが、会場用の全画面ページで流れます。</p>
        </div>
        <nav className={styles.headerNav}>
          <Link href="/exhibit" target="_blank" rel="noopener">
            会場の展示を開く
          </Link>
          <Link href="/ai">AI に描かせる</Link>
          <Link href="/editor" className={styles.primary}>
            新しい展示をつくる
          </Link>
        </nav>
      </header>

      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}

      {ready && state.works.length === 0 ? (
        <section className={styles.empty}>
          <p>まだ展示がありません。</p>
          <Link href="/editor" className={styles.primary}>
            最初の展示をつくる
          </Link>
        </section>
      ) : null}

      <ul className={styles.grid}>
        {state.works.map((w) => {
          const preset = matchPreset(w.settings);
          const isExhibit = state.exhibitId === w.id;
          return (
            <li key={w.id} className={styles.card}>
              <Link href={`/works/${w.id}`} className={styles.thumb} style={{ background: w.settings.paperColor }}>
                {w.thumbnail ? (
                  // data URL の見本画像なので next/image の最適化は使わない
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={w.thumbnail} alt={`${w.name}の見本`} />
                ) : (
                  <span className={styles.noThumb}>見本なし</span>
                )}
                {isExhibit ? <span className={styles.badge}>会場で展示中</span> : null}
                {w.kind === "ai" ? <span className={`${styles.badge} ${styles.aiBadge}`}>AI の絵</span> : null}
              </Link>
              <div className={styles.body}>
                <h2>{w.name}</h2>
                <p className={styles.meta}>
                  <span
                    className={styles.swatch}
                    style={{ background: w.settings.inkColor }}
                    aria-hidden
                  />
                  {w.kind === "ai" ? (w.ai?.brushLabel ?? "") || (preset ? preset.name : "調整した筆") : preset ? preset.name : "調整した筆"}
                  {w.drawing && w.kind === "ai" ? <span className={styles.dot}>・ 加筆あり</span> : null}
                  {w.ai?.music ? <span className={styles.dot}>・ ♪ 曲つき</span> : null}
                  <span className={styles.dot}>・</span>
                  {formatDate(w.updatedAt)}
                </p>
                {confirming === w.id ? (
                  <div className={styles.confirm}>
                    <span>「{w.name}」を削除しますか？元に戻せません。</span>
                    <div className={styles.actions}>
                      <button type="button" className={styles.danger} onClick={() => remove(w)}>
                        削除する
                      </button>
                      <button type="button" onClick={() => setConfirming(null)}>
                        やめる
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className={styles.actions}>
                    <Link href={`/works/${w.id}`}>開く</Link>
                    <Link href={w.kind === "ai" ? `/ai?id=${w.id}` : `/editor?id=${w.id}`}>
                      {w.kind === "ai" ? "加筆" : "編集"}
                    </Link>
                    {isExhibit || w.kind === "ai" ? null : (
                      <button type="button" onClick={() => commit(commitWorks(setExhibit(readWorks(), w.id)))}>
                        会場の展示にする
                      </button>
                    )}
                    <button type="button" className={styles.dangerText} onClick={() => setConfirming(w.id)}>
                      削除
                    </button>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
