/**
 * 消しゴム。ドラッグした道筋に沿って、墨の層を白に戻す（重ねた和紙の地が見える）。
 * 跡を一定の間隔で置き、何回か重なって中心が消え切るように 1 回の強さを決める。
 * 縁は softness でくっきり〜ぼかしまで連続して変えられる。
 */

import type { InkRenderer } from "./renderer";

export interface EraserOptions {
  /** 消しゴムの直径 [CSS px] */
  size: number;
  /** 縁のぼかし 0..1（0 = くっきり、1 = なだらか） */
  softness: number;
}

export const ERASER_LIMITS = {
  size: { min: 4, max: 200 },
} as const;

export const DEFAULT_ERASER: EraserOptions = { size: 40, softness: 0.5 };

/** 跡と跡の間隔（直径に対する割合） */
const SPACING = 0.12;
/** 一度なぞった中心が、どこまで消えるか */
const CENTER_CLEAR = 0.985;

/**
 * 紙の画素で表した消しゴムの大きさの上限。
 * 画面で選ぶ大きさ（ERASER_LIMITS、画面の px）は、大きな紙を縮めて見せている時に紙の画素へ直すと何倍にもなるので、
 * 描く・記録する側はこの上限で抑える（画面の上限で抑えると、見えている丸より狭くしか消えない）
 */
export const ERASER_PAPER_MAX = 1200;

export const sanitizeEraser = (
  input: Partial<EraserOptions> | null | undefined,
  /** 大きさの上限。画面で選ぶ時は ERASER_LIMITS、紙の画素で描く・記録する時は ERASER_PAPER_MAX */
  maxSize: number = ERASER_LIMITS.size.max,
): EraserOptions => {
  const size = Number(input?.size);
  const softness = Number(input?.softness);
  return {
    size: Number.isFinite(size) ? Math.min(maxSize, Math.max(ERASER_LIMITS.size.min, size)) : DEFAULT_ERASER.size,
    softness: Number.isFinite(softness) ? Math.min(1, Math.max(0, softness)) : DEFAULT_ERASER.softness,
  };
};

export interface Eraser {
  readonly active: boolean;
  down(x: number, y: number, options: EraserOptions): void;
  move(x: number, y: number): void;
  up(): void;
}

export const createEraser = (renderer: InkRenderer): Eraser => {
  let active = false;
  let x = 0;
  let y = 0;
  let moved = 0;
  /** 次の跡までの残りの距離 */
  let carry = 0;
  let opt = DEFAULT_ERASER;

  const radius = () => opt.size / 2;
  const step = () => Math.max(0.75, opt.size * SPACING);
  /** 中心を通る跡の数から、1 回の強さを決める（なぞり終えた中心が CENTER_CLEAR まで消える） */
  const alpha = () => {
    if (opt.softness <= 0.001) return 1;
    const overlaps = Math.max(1, opt.size / step());
    return 1 - Math.pow(1 - CENTER_CLEAR, 1 / overlaps);
  };
  const stamp = (px: number, py: number) => renderer.eraseDot(px, py, radius(), opt.softness, alpha());

  return {
    get active() {
      return active;
    },
    down(px, py, options) {
      opt = sanitizeEraser(options, ERASER_PAPER_MAX);
      active = true;
      x = px;
      y = py;
      moved = 0;
      carry = 0;
      stamp(px, py);
    },
    move(px, py) {
      if (!active) return;
      const dx = px - x;
      const dy = py - y;
      const dist = Math.hypot(dx, dy);
      if (dist < 0.01) return;
      const s = step();
      // 道筋に沿って等間隔に跡を置く（区間をまたいで間隔を引き継ぐ）
      let pos = s - carry;
      while (pos <= dist) {
        stamp(x + (dx * pos) / dist, y + (dy * pos) / dist);
        pos += s;
      }
      carry = dist - (pos - s);
      moved += dist;
      x = px;
      y = py;
    },
    up() {
      if (!active) return;
      active = false;
      // ほとんど動かさずに離したら（タップ）、その場を丸く消し切る
      if (moved < step()) {
        const n = Math.ceil(opt.size / step());
        for (let k = 1; k < n; k++) stamp(x, y);
      }
    },
  };
};
