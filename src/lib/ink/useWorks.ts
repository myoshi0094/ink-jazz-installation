"use client";

import { useMemo, useSyncExternalStore } from "react";
import { EMPTY_WORKS, WORKS_KEY, migrateLegacy, parseWorks, saveWorks, type WorksState } from "./works";

// 同じタブ内の保存は storage イベントが飛ばないので、自前で通知する
const listeners = new Set<() => void>();

const storage = () => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

let migrated = false;

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
};

const getSnapshot = (): string | null => {
  const s = storage();
  if (!migrated) {
    migrated = true;
    migrateLegacy(s);
  }
  try {
    return s?.getItem(WORKS_KEY) ?? null;
  } catch {
    return null;
  }
};

const getServerSnapshot = (): string | null => null;

/**
 * 保存した展示の一覧。保存・削除のたびに更新される。
 * ready はブラウザの保存領域を読み終えたか（サーバー描画と最初の描画では false）
 */
export const useWorks = (): { state: WorksState; ready: boolean } => {
  const raw = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  const state = useMemo(() => (raw === null ? EMPTY_WORKS : parseWorks(raw)), [raw]);
  return { state, ready };
};

/** 保存して、同じタブで購読している画面にも知らせる。成功したら true */
export const commitWorks = (next: WorksState): boolean => {
  const ok = saveWorks(next, storage());
  if (ok) for (const l of listeners) l();
  return ok;
};

/** 最新の保存内容（操作の直前に読み直して、別タブでの変更を消さないようにする） */
export const readWorks = (): WorksState => {
  const raw = getSnapshot();
  return raw === null ? EMPTY_WORKS : parseWorks(raw);
};
