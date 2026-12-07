"use client";

/**
 * パネルを見出しでつかんで動かせるようにする。位置はこのブラウザに覚えておき、次に開いた時も同じ場所に出す。
 * 見出しのダブルクリックで元の位置（右端）に戻る。パネルは画面の外へははみ出さない。
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

export interface PanelPosition {
  /** 画面左上からの位置 [CSS px] */
  x: number;
  y: number;
}

/** 画面の端に残す余白 */
const MARGIN = 8;
/** 開いたパネルを下へ動かしても、これだけの高さは残す */
const MIN_OPEN_HEIGHT = 320;

export const parsePosition = (json: string | null): PanelPosition | null => {
  try {
    const v = JSON.parse(json ?? "null") as unknown;
    if (v && typeof v === "object") {
      const { x, y } = v as Record<string, unknown>;
      if (typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)) return { x, y };
    }
  } catch {
    // 壊れた値は捨てて既定の位置に戻す
  }
  return null;
};

/** パネルが画面の中に収まる位置へ寄せる */
export const clampPosition = (
  pos: PanelPosition,
  panel: { width: number; height: number },
  viewport: { width: number; height: number },
  open: boolean,
): PanelPosition => {
  const maxX = Math.max(MARGIN, viewport.width - panel.width - MARGIN);
  const keep = open ? MIN_OPEN_HEIGHT : panel.height;
  const maxY = Math.max(MARGIN, viewport.height - keep - MARGIN);
  return {
    x: Math.round(Math.min(maxX, Math.max(MARGIN, pos.x))),
    y: Math.round(Math.min(maxY, Math.max(MARGIN, pos.y))),
  };
};

/* 覚えた位置は localStorage に置き、同じタブの中の変更も購読できるようにする */
const listeners = new Set<() => void>();
const snapshots = new Map<string, { raw: string | null; value: PanelPosition | null }>();

const readStored = (key: string): PanelPosition | null => {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(key);
  } catch {
    // 保存領域が使えなければ、既定の位置のまま
  }
  const cached = snapshots.get(key);
  if (cached && cached.raw === raw) return cached.value;
  const value = parsePosition(raw);
  snapshots.set(key, { raw, value });
  return value;
};

const writeStored = (key: string, pos: PanelPosition | null) => {
  try {
    if (pos) window.localStorage.setItem(key, JSON.stringify(pos));
    else window.localStorage.removeItem(key);
  } catch {
    // 覚えられなくても、このページを開いている間は動かせる
  }
  for (const fn of listeners) fn();
};

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  window.addEventListener("storage", fn);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", fn);
  };
};

export const useDraggablePanel = (options: {
  storageKey: string;
  panelRef: RefObject<HTMLElement | null>;
  open: boolean;
}) => {
  const { storageKey, panelRef, open } = options;
  const stored = useSyncExternalStore(
    subscribe,
    () => readStored(storageKey),
    () => null,
  );
  /** ドラッグ中の位置。離すまでは保存しない */
  const [live, setLiveState] = useState<PanelPosition | null>(null);
  const liveRef = useRef<PanelPosition | null>(null);
  const setLive = (pos: PanelPosition | null) => {
    liveRef.current = pos;
    setLiveState(pos);
  };
  const drag = useRef<{ id: number; dx: number; dy: number } | null>(null);

  const measure = useCallback(() => {
    const rect = panelRef.current?.getBoundingClientRect();
    return {
      panel: { width: rect?.width ?? 320, height: rect?.height ?? 48 },
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
  }, [panelRef]);

  // 画面が小さくなったり、パネルを開いて背が伸びたりしたら、はみ出さないよう寄せ直す
  useEffect(() => {
    if (!stored) return;
    const fit = () => {
      const { panel, viewport } = measure();
      const next = clampPosition(stored, panel, viewport, open);
      if (next.x !== stored.x || next.y !== stored.y) writeStored(storageKey, next);
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [stored, open, storageKey, measure]);

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || drag.current) return;
    // 見出しの中のボタンは押せるようにする
    if (e.target instanceof Element && e.target.closest("button, a, input, select, textarea")) return;
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    setLive({ x: rect.left, y: rect.top });
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const { panel, viewport } = measure();
    setLive(clampPosition({ x: e.clientX - d.dx, y: e.clientY - d.dy }, panel, viewport, open));
  };

  const onPointerEnd = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    const pos = liveRef.current;
    // 先に保存してから手を離した位置を消すので、元の位置へ一瞬戻らない
    if (pos) writeStored(storageKey, pos);
    setLive(null);
  };

  const reset = () => {
    drag.current = null;
    setLive(null);
    writeStored(storageKey, null);
  };

  const pos = live ?? stored;
  /** 動かした後は左上を基準に置く。開いている時は下端まで伸ばし、中身はパネルの中でスクロールする */
  const style: CSSProperties | undefined = pos
    ? { left: pos.x, top: pos.y, right: "auto", bottom: open ? 16 : "auto" }
    : undefined;

  return {
    style,
    moved: pos !== null,
    dragging: live !== null,
    reset,
    handleProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd,
      onDoubleClick: (e: ReactMouseEvent<HTMLElement>) => {
        if (e.target instanceof Element && e.target.closest("button, a, input")) return;
        reset();
      },
    },
  };
};
