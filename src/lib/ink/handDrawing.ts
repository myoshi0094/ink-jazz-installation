/**
 * 手で描いた絵の記録と再生。
 * 筆を置いてから離すまでの動き（座標・時刻・筆圧・音の大きさ）を筆画ごとに残し、
 * 同じ筆（handBrush）に同じ順・同じ間合いで渡し直すと、同じ絵が一筆ずつ描き直される。
 */

import { ERASER_PAPER_MAX, createEraser, sanitizeEraser, type EraserOptions } from "./eraser";
import { createHandBrush } from "./handBrush";
import { clamp01 } from "./math";
import type { InkRenderer } from "./renderer";
import { DEFAULT_SETTINGS, sanitizeSettings, settingsEqual, type BrushSettings } from "./settings";

/** 1 点: [x, y, t, p, a]。x, y は CSS px、t は筆を置いてからの ms、p は筆圧（-1 は筆圧なし）、a は音の大きさ */
export type HandPoint = [number, number, number, number, number];

export interface HandStroke {
  /** 消しゴムで消した筆画なら "eraser"（大きさとぼかしを持つ）。筆なら省く */
  tool?: "eraser";
  /** 消しゴムの直径 [CSS px] */
  size?: number;
  /** 消しゴムの縁のぼかし 0..1 */
  softness?: number;
  /** brushes の何番目の筆で描いたか（消しゴムでは 0） */
  brush: number;
  /** 毛並みとにじみの乱数の種 */
  seed: number;
  /** 筆を離した時刻（筆を置いてからの ms） */
  end: number;
  points: HandPoint[];
}

export interface HandDrawing {
  /** 描いた時の和紙の大きさ（CSS px） */
  width: number;
  height: number;
  /** 使った筆。途中で筆を替えると増える */
  brushes: BrushSettings[];
  strokes: HandStroke[];
}

export const HAND_LIMITS = {
  strokes: 2000,
  /** 全体の点の数。保存領域を使い切らないための上限 */
  points: 60000,
} as const;

/** 筆画と筆画の間の休み [s]（再生時） */
const GAP_S = 0.35;
/** 再生の時間の刻み [s]。刻みを固定すると、何度再生しても同じ絵になる */
const STEP_S = 1 / 60;

const round = (v: number, digits: number) => {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
};

const pointOf = (x: number, y: number, t: number, p: number | null, a: number): HandPoint => [
  round(x, 1),
  round(y, 1),
  Math.max(0, Math.round(t)),
  p === null ? -1 : round(clamp01(p), 2),
  round(clamp01(a), 2),
];

/** 保存データや読み込んだ JSON を、描ける記録に整える。描ける筆画が無ければ null */
export const parseHandDrawing = (input: unknown): HandDrawing | null => {
  if (!input || typeof input !== "object") return null;
  const r = input as Record<string, unknown>;
  const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
  const brushes = (Array.isArray(r.brushes) ? r.brushes : []).slice(0, 64).map((b) => sanitizeSettings(b));
  // 消しゴムしか使っていない記録でも、和紙の色を決めるために筆を 1 本は持つ
  if (brushes.length === 0) brushes.push(sanitizeSettings({}));
  const strokes: HandStroke[] = [];
  let total = 0;
  for (const s of Array.isArray(r.strokes) ? r.strokes.slice(0, HAND_LIMITS.strokes) : []) {
    if (!s || typeof s !== "object") continue;
    const sr = s as Record<string, unknown>;
    const points: HandPoint[] = [];
    let lastT = 0;
    for (const pt of Array.isArray(sr.points) ? sr.points : []) {
      if (!Array.isArray(pt) || pt.length < 3) continue;
      const [x, y, t] = pt.map((v) => num(v, NaN));
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t)) continue;
      const p = num(pt[3], -1);
      // 時刻は戻らない
      lastT = Math.max(lastT, t);
      points.push(pointOf(x, y, lastT, p < 0 ? null : p, num(pt[4], 0.5)));
    }
    if (points.length === 0) continue;
    if (total + points.length > HAND_LIMITS.points) break;
    total += points.length;
    const brush = Math.min(brushes.length - 1, Math.max(0, Math.round(num(sr.brush, 0))));
    const base = { brush, seed: Math.round(num(sr.seed, 1)) >>> 0, end: Math.max(lastT, num(sr.end, lastT)), points };
    if (sr.tool === "eraser") {
      const e = sanitizeEraser({ size: num(sr.size, NaN), softness: num(sr.softness, NaN) }, ERASER_PAPER_MAX);
      strokes.push({ tool: "eraser", size: e.size, softness: e.softness, ...base, brush: 0 });
    } else {
      strokes.push(base);
    }
  }
  // 筆で描いた筆画が無ければ（消しゴムだけなら）、描き直す絵は無い
  if (!strokes.some((st) => st.tool !== "eraser")) return null;
  return {
    width: Math.max(1, Math.round(num(r.width, 1200))),
    height: Math.max(1, Math.round(num(r.height, 800))),
    brushes,
    strokes,
  };
};

export const countPoints = (d: HandDrawing): number => d.strokes.reduce((n, s) => n + s.points.length, 0);

/** 手で描いた筆運びを記録する */
export const createHandRecorder = () => {
  let width = 0;
  let height = 0;
  let brushes: BrushSettings[] = [];
  let strokes: HandStroke[] = [];
  let current: { stroke: HandStroke; startMs: number } | null = null;
  let total = 0;

  return {
    /** 和紙の大きさを伝える。描いている途中で広がったら大きい方を残す */
    size(w: number, h: number) {
      width = Math.max(width, Math.round(w));
      height = Math.max(height, Math.round(h));
    },

    /** まだ一筆を記録できるか。上限に達したら、描き始めないようにする（和紙と記録がずれないように） */
    canBegin() {
      return strokes.length < HAND_LIMITS.strokes && total < HAND_LIMITS.points;
    },

    begin(settings: BrushSettings, seed: number, x: number, y: number, t: number, p: number | null, a: number) {
      if (strokes.length >= HAND_LIMITS.strokes || total >= HAND_LIMITS.points) {
        current = null;
        return;
      }
      let brush = brushes.findIndex((b) => settingsEqual(b, settings));
      if (brush < 0) {
        brushes = [...brushes, { ...settings }];
        brush = brushes.length - 1;
      }
      const stroke: HandStroke = { brush, seed, end: 0, points: [pointOf(x, y, 0, p, a)] };
      strokes = [...strokes, stroke];
      total += 1;
      current = { stroke, startMs: t };
    },

    /** 消しゴムで消し始める */
    beginErase(options: EraserOptions, x: number, y: number, t: number) {
      if (strokes.length >= HAND_LIMITS.strokes || total >= HAND_LIMITS.points) {
        current = null;
        return;
      }
      const e = sanitizeEraser(options, ERASER_PAPER_MAX);
      const stroke: HandStroke = {
        tool: "eraser",
        size: e.size,
        softness: round(e.softness, 2),
        brush: 0,
        seed: 0,
        end: 0,
        points: [pointOf(x, y, 0, null, 0)],
      };
      strokes = [...strokes, stroke];
      total += 1;
      current = { stroke, startMs: t };
    },

    point(x: number, y: number, t: number, p: number | null, a: number) {
      if (!current || total >= HAND_LIMITS.points) return;
      current.stroke.points.push(pointOf(x, y, t - current.startMs, p, a));
      total += 1;
    },

    end(t: number) {
      if (!current) return;
      current.stroke.end = Math.max(0, Math.round(t - current.startMs));
      current = null;
    },

    /** 最後の一筆を取り消す */
    pop() {
      const last = strokes[strokes.length - 1];
      if (!last) return;
      total -= last.points.length;
      strokes = strokes.slice(0, -1);
    },

    clear() {
      strokes = [];
      brushes = [];
      total = 0;
      current = null;
    },

    /** 保存した記録から続きを描く */
    load(d: HandDrawing) {
      width = Math.max(width, d.width);
      height = Math.max(height, d.height);
      brushes = d.brushes.map((b) => ({ ...b }));
      strokes = d.strokes.map((s) => ({ ...s, points: s.points.map((p) => [...p] as HandPoint) }));
      total = countPoints(d);
      current = null;
    },

    /** いままでの記録。筆画が無ければ null */
    get(): HandDrawing | null {
      // 使われなくなった筆は除き、番号を詰める
      const finished = strokes.filter((s) => s !== current?.stroke);
      // 筆で描いた筆画が 1 つも無ければ、絵は無い（白紙を消しただけ）
      if (!finished.some((s) => s.tool !== "eraser")) return null;
      const used = [...new Set(finished.filter((s) => s.tool !== "eraser").map((s) => s.brush))].sort(
        (a, b) => a - b,
      );
      const remap = new Map(used.map((b, i) => [b, i]));
      return {
        width: Math.max(1, width),
        height: Math.max(1, height),
        brushes: used.map((b) => ({ ...(brushes[b] ?? DEFAULT_SETTINGS) })),
        strokes: finished.map((s) => ({
          ...s,
          brush: s.tool === "eraser" ? 0 : (remap.get(s.brush) ?? 0),
          points: s.points.map((p) => [...p] as HandPoint),
        })),
      };
    },
  };
};

export type HandRecorder = ReturnType<typeof createHandRecorder>;

export interface HandPlayer {
  /** dt 秒だけ描き進める。すべて描き終えたら true */
  step(dt: number): boolean;
  /** 残りを一気に描き切る */
  finish(): void;
  /** 進み具合 0..1 */
  progress(): number;
}

/**
 * 記録した筆運びを、手で描いた時と同じ間合いで同じ筆に渡し直す。
 * 筆画と筆画の間は記録せず、一定の休みを置く
 */
export const createHandPlayer = (options: {
  drawing: HandDrawing;
  renderer: InkRenderer;
  /** 筆を替える時に呼ばれる。描画処理が読む設定をこの筆に切り替える */
  onBrush: (settings: BrushSettings) => void;
}): HandPlayer => {
  const { drawing, renderer, onBrush } = options;
  let level = 0.5;
  const eraser = createEraser(renderer);
  const brush = createHandBrush({
    renderer,
    settings: () => drawing.brushes[current?.brush ?? 0] ?? drawing.brushes[0],
    audioLevel: () => level,
  });

  // 時間は 1/60 秒の刻み（tick）で数える。筆画は必ず刻みの境目で始め、筆画の中の時刻はその筆画の始まりから測る。
  // そうすると筆画の描かれ方が前の筆画の長さに左右されず、一筆だけを描き直しても全体を描き直しても同じになる
  const STEP_MS = STEP_S * 1000;
  const GAP_TICKS = Math.round(GAP_S / STEP_S);
  const ticksOf = (s: HandStroke) => Math.ceil(s.end / STEP_MS) + 1;
  const total = drawing.strokes.reduce((n, s) => n + GAP_TICKS + ticksOf(s), 0) || 1;

  let index = 0;
  let pointIndex = 0;
  let current: HandStroke | null = null;
  /** いまの刻み */
  let tickCount = 0;
  /** いまの筆画を始めた刻み */
  let startTick = 0;
  /** 次の筆画を始めてよい刻み */
  let waitUntil = GAP_TICKS;
  let acc = 0;

  const tick = () => {
    tickCount++;
    if (!current && index < drawing.strokes.length && tickCount >= waitUntil) {
      const s = drawing.strokes[index];
      current = s;
      startTick = tickCount;
      const [x, y, , p, a] = s.points[0];
      if (s.tool === "eraser") {
        eraser.down(x, y, sanitizeEraser({ size: s.size, softness: s.softness }, ERASER_PAPER_MAX));
      } else {
        onBrush(drawing.brushes[s.brush]);
        level = a;
        brush.down(x, y, 0, p < 0 ? null : p, s.seed);
      }
      pointIndex = 1;
    }
    const s = current;
    // 筆画の始まりからの時刻 [ms]
    const local = (tickCount - startTick) * STEP_MS;
    if (s) {
      while (pointIndex < s.points.length && s.points[pointIndex][2] <= local) {
        const [x, y, t, p, a] = s.points[pointIndex];
        if (s.tool === "eraser") {
          eraser.move(x, y);
        } else {
          level = a;
          brush.move(x, y, t, p < 0 ? null : p);
        }
        pointIndex++;
      }
      if (pointIndex >= s.points.length && s.end <= local) {
        if (s.tool === "eraser") eraser.up();
        else brush.up();
        current = null;
        index++;
        waitUntil = tickCount + GAP_TICKS;
        return;
      }
    }
    brush.idle(STEP_S, local);
  };

  const player: HandPlayer = {
    step(dt) {
      acc += Math.max(0, dt);
      while (acc >= STEP_S - 1e-9) {
        acc -= STEP_S;
        tick();
        if (index >= drawing.strokes.length) return true;
      }
      return index >= drawing.strokes.length;
    },
    finish() {
      for (let guard = 0; guard < 2_000_000 && index < drawing.strokes.length; guard++) tick();
    },
    progress() {
      return index >= drawing.strokes.length ? 1 : clamp01(tickCount / total);
    },
  };
  return player;
};
