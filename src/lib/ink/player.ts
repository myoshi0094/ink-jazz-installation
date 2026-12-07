/**
 * AI が返した軌跡を、筆が実際に動くように時間をかけてなぞる。
 * 墨の減り・速さの緩急・起筆のにじみ・払いはインスタレーションと同じ筆の処理に任せる。
 */

import { brushDynamics, type BrushTuning } from "./dynamics";
import { clamp, clamp01, follow, lerp, smoothstep } from "./math";
import { beatSeconds, loudnessAt, snapToBeat, type MusicAnalysis } from "./music";
import { createNoise, seededRandom, type Noise } from "./noise";
import { createInkRenderer, paintPaper, type InkRenderer } from "./renderer";
import type { BrushSettings } from "./settings";
import { resampleStroke, type StrokePoint } from "./resample";
import type { Drawing, DrawingStroke } from "./strokes";

/** 運筆の速さ: 設定の遅い〜速いの間のどこを使うか */
const SPEED_POSITION = { slow: 0.08, medium: 0.3, fast: 0.75 } as const;
/** 墨の含み: 筆に残る墨の初期量と、かすれの偏り */
const INK_LOAD = {
  wet: { ink: 1, dryness: -0.15 },
  normal: { ink: 0.85, dryness: 0 },
  dry: { ink: 0.5, dryness: 0.25 },
} as const;
/** 筆画と筆画の間の休み [s] */
const GAP_S = 0.35;
/**
 * 時間の刻み [s]。画面の更新間隔にかかわらず、この刻みで描き進める。
 * 刻みが一定なので、同じ乱数の種なら何度描いても（書き出したスケッチでも）同じ絵になる
 */
const STEP_S = 1 / 60;
/** 一度に進める時間の上限 [s]（タブ復帰時などに長く止まらないよう） */
const MAX_DT = 1;

/** 曲に合わせる時の、筆画ごとの描き始めと描き終わりの時刻 [s] */
export interface StrokeWindow {
  start: number;
  end: number;
}

/**
 * 曲に合わせて、筆画ごとの描く時間を決める。
 * - 描き始めは AI が決めた時刻（無ければ曲全体に等しく並べる）を、いちばん近い拍にそろえる
 * - 描き終わりは、その筆の本来の速さで描ける時間。次の筆画（最後なら曲の終わり）までに収まらなければ速めて収める
 */
export const planTimeline = (
  strokes: { at?: number }[],
  /** 筆画ごとの、本来の速さで描くのにかかる時間 [s] */
  natural: number[],
  music: MusicAnalysis,
): StrokeWindow[] => {
  const n = strokes.length;
  const beat = beatSeconds(music);
  const last = Math.max(0, music.duration - beat * 0.5);
  const starts: number[] = [];
  for (let i = 0; i < n; i++) {
    const at = strokes[i].at ?? (i / Math.max(1, n)) * music.duration * 0.9;
    let t = snapToBeat(music, clamp(at, 0, last));
    // 前の筆画より前には戻らず、少なくとも半拍あける
    if (i > 0) t = Math.max(t, starts[i - 1] + beat * 0.5);
    starts.push(Math.min(t, last));
  }
  return starts.map((start, i) => {
    const limit = (i < n - 1 ? starts[i + 1] : music.duration) - start;
    // 次の筆画の少し前には描き終える。間が無い時は半拍ぶん描く
    const room = Math.max(beat * 0.5, limit * 0.9);
    const length = clamp(natural[i] ?? beat, Math.min(beat * 0.5, room), room);
    return { start, end: start + length };
  });
};

interface ActiveStroke {
  /** 何番目の筆画か */
  order: number;
  def: DrawingStroke;
  path: StrokePoint[];
  /** 次に描く区間の始点 */
  index: number;
  /** path 上の現在位置（区間内の進み） */
  carry: number;
  travel: number;
  totalLength: number;
  ink: number;
  speed: number;
  dwell: number;
  width: number;
  seed: number;
}

export interface StrokePlayer {
  /** dt 秒だけ描き進める。すべて描き終えたら true */
  step(dt: number): boolean;
  /** 残りを一気に描き切る */
  finish(): void;
  /** 進み具合 0..1 */
  progress(): number;
}

/**
 * AI の絵を描く道具一式（和紙・筆・なぞり）を、乱数の種から作る。
 * 同じ種・同じ大きさ・同じ筆なら、アプリでも書き出したスケッチでも同じ絵になる
 */
export const startDrawing = (options: {
  /** 墨の層。変換なしで画素の座標に描く */
  ctx: CanvasRenderingContext2D;
  paper: HTMLCanvasElement;
  /** 紙の大きさ [px] */
  width: number;
  height: number;
  drawing: Drawing;
  /** 作品の座標 1 単位あたりの画素数 */
  unit: number;
  seed: number;
  settings: () => BrushSettings;
  /** 曲に合わせて描く時の曲の解析 */
  music?: MusicAnalysis | null;
}): StrokePlayer => {
  const { ctx, paper, width, height, drawing, unit, seed, settings, music } = options;
  paintPaper(paper, width, height, settings().paperColor, seededRandom(seed + 3));
  const renderer = createInkRenderer({
    ctx,
    noise: createNoise(seededRandom(seed + 1)),
    settings,
    rand: seededRandom(seed),
  });
  renderer.scale = Math.min(width, height) / 900;
  renderer.clear();
  return createStrokePlayer({
    drawing,
    renderer,
    noise: createNoise(seededRandom(seed + 2)),
    settings,
    unit,
    music,
  });
};

export const createStrokePlayer = (options: {
  drawing: Drawing;
  renderer: InkRenderer;
  noise: Noise;
  settings: () => BrushSettings;
  /** 作品の座標 1 単位あたりの画素数 */
  unit: number;
  /** 曲に合わせて描く時の曲の解析。時刻 0 が曲の始まりになる */
  music?: MusicAnalysis | null;
}): StrokePlayer => {
  const { drawing, renderer, noise, settings, unit } = options;
  const music = options.music ?? null;
  const spacing = Math.max(2, 3 * renderer.scale);
  const strokes = drawing.strokes.map((s) =>
    resampleStroke(
      s.points.map((pt) => ({ x: pt.x * unit, y: pt.y * unit, p: pt.p })),
      spacing,
    ),
  );
  const lengths = strokes.map((path) =>
    path.reduce((sum, pt, i) => (i === 0 ? 0 : sum + Math.hypot(pt.x - path[i - 1].x, pt.y - path[i - 1].y)), 0),
  );
  const grandTotal = lengths.reduce((a, b) => a + b, 0) || 1;
  /** 筆の本来の速さ [px/s] */
  const baseSpeed = (s: DrawingStroke) =>
    lerp(settings().speedMin, settings().speedMax, SPEED_POSITION[s.speed]) * renderer.scale;
  const plan = music
    ? planTimeline(
        drawing.strokes,
        drawing.strokes.map((s, i) => lengths[i] / Math.max(1, baseSpeed(s))),
        music,
      )
    : null;

  let strokeIndex = -1;
  let active: ActiveStroke | null = null;
  let gap = 0.3;
  let doneLength = 0;
  let clock = 0;
  let acc = 0;

  const begin = (i: number): ActiveStroke => ({
    order: i,
    def: drawing.strokes[i],
    path: strokes[i],
    index: 0,
    carry: 0,
    travel: 0,
    totalLength: lengths[i],
    ink: INK_LOAD[drawing.strokes[i].ink].ink,
    speed: 0,
    dwell: 0,
    width: 0,
    seed: (i + 1) * 97.13,
  });

  /** 一筆を dt 秒ぶん進める。描き終えたら true */
  const advance = (s: ActiveStroke, dt: number): boolean => {
    const cfg = settings();
    const scale = renderer.scale;
    const t = s.totalLength > 0 ? s.travel / s.totalLength : 1;
    const ending = smoothstep(0.82, 1, t);

    // 速さ: 指定の速さを基準に、Perlin Noise で緩急をつける。払いは抜けながら加速し、止めは減速する
    // 曲に合わせる時は、決めた時間で描き切れる速さを基準にする
    const slot = plan ? plan[s.order] : null;
    const base = slot
      ? s.totalLength / Math.max(STEP_S, slot.end - slot.start)
      : lerp(cfg.speedMin, cfg.speedMax, SPEED_POSITION[s.def.speed]) * scale;
    let target = base * (0.7 + 0.6 * noise(clock * 0.5, s.seed));
    if (s.def.ending === "harai") target *= 1 + 1.5 * ending;
    else target *= 1 - 0.7 * smoothstep(0.85, 1, t);
    s.speed += (Math.max(target, 4 * scale) - s.speed) * follow(dt, 0.25);
    if (slot) {
      // 遅れたら追いつく（描き終わりの時刻までに残りを描き切る）
      const left = slot.end - clock;
      const need = (s.totalLength - s.travel) / Math.max(STEP_S * 2, left);
      s.speed = Math.max(s.speed, need);
    }

    let budget = s.speed * dt;
    const startTravel = s.travel;
    while (budget > 0 && s.index < s.path.length - 1) {
      const a = s.path[s.index];
      const b = s.path[s.index + 1];
      const segLen = Math.hypot(b.x - a.x, b.y - a.y);
      const remaining = segLen - s.carry;
      if (remaining > budget) {
        s.carry += budget;
        budget = 0;
        break;
      }
      budget -= remaining;
      s.carry = 0;
      s.index++;

      const tt = s.totalLength > 0 ? (s.travel + remaining) / s.totalLength : 1;
      // 起筆は強く押し、払いでは穂先が抜ける
      let envelope = b.p * (tt < 0.05 ? lerp(0.7, 1, tt / 0.05) : 1);
      if (s.def.ending === "harai") envelope *= 1 - 0.9 * smoothstep(0.85, 1, tt);

      const tuning: BrushTuning = {
        pressure: cfg.pressure,
        dryness: cfg.dryness + INK_LOAD[s.def.ink].dryness,
        bleed: cfg.bleed,
      };
      const state = brushDynamics(
        {
          speedNorm: s.speed / (400 * scale),
          stillness: 1,
          ink: s.ink,
          // 曲に合わせる時は、その時刻の曲の強さで筆圧が変わる
          audioLevel: music ? loudnessAt(music, clock) : 0.5,
          envelope,
          grain: 0.5 + 0.5 * (noise(clock * 0.9, s.seed + 200) - 0.5),
        },
        tuning,
      );
      const width = renderer.widthFor(state.pressure);
      const prevWidth = s.width || width;
      renderer.drawSegment(a.x, a.y, b.x, b.y, prevWidth, width, s.travel, state, s);
      renderer.drawBleed(b.x, b.y, width, state, s);
      s.width = width;
      s.travel += segLen;
      // 長い画ほど墨が切れてかすれるが、意図した線は最後まで残す
      s.ink = Math.max(
        0.08,
        clamp01(s.ink - (segLen / Math.max(0.4, scale)) * 0.00045 * (0.5 + state.pressure) * cfg.inkUsage),
      );
    }
    s.dwell = s.speed < 12 * scale ? s.dwell + dt : Math.max(0, s.dwell - dt * 2);
    doneLength += s.travel - startTravel;
    return s.index >= s.path.length - 1;
  };

  const done = () => !active && strokeIndex >= strokes.length - 1;

  /** 時間を STEP_S だけ進める */
  const tick = () => {
    clock += STEP_S;
    if (plan) {
      // 曲に合わせる時は、筆画ごとに決めた時刻に描き始める
      if (active && advance(active, STEP_S)) {
        renderer.endStroke(active.travel);
        active = null;
      }
      if (!active && strokeIndex < strokes.length - 1 && clock >= plan[strokeIndex + 1].start) {
        strokeIndex++;
        active = begin(strokeIndex);
      }
      return;
    }
    if (active) {
      if (advance(active, STEP_S)) {
        renderer.endStroke(active.travel);
        active = null;
        gap = GAP_S;
      }
      return;
    }
    if (strokeIndex >= strokes.length - 1) return;
    gap -= STEP_S;
    if (gap <= 0) {
      strokeIndex++;
      active = begin(strokeIndex);
    }
  };

  const player: StrokePlayer = {
    step(dt) {
      acc += Math.min(MAX_DT, Math.max(0, dt));
      while (acc >= STEP_S - 1e-9 && !done()) {
        acc -= STEP_S;
        tick();
      }
      return done();
    },

    finish() {
      // 同じ物理・同じ刻みで、時間だけを早送りする
      for (let guard = 0; guard < 2_000_000 && !done(); guard++) tick();
    },

    progress() {
      return clamp01(doneLength / grandTotal);
    },
  };

  return player;
};
