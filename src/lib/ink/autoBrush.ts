/**
 * 自動の筆。即興で一筆ずつフレーズを描き、休み、また余白へ筆を置く。
 * インスタレーションと、p5.js に書き出したスケッチが同じこの処理で描く。
 */

import { COVERAGE, brushDynamics, coverageRegulation, measureCoverage } from "./dynamics";
import { clamp01, follow, lerp, smoothstep } from "./math";
import type { Noise } from "./noise";
import type { InkRenderer } from "./renderer";
import type { BrushSettings } from "./settings";

/** 自動の筆が曲がれる最小の半径（線幅に対する倍率） */
const MIN_TURN_RADIUS = 0.6;

/** 余白の量に応じた、休みと一筆の長さの倍率 */
export interface Regulation {
  restScale: number;
  strokeScale: number;
}

export interface AutoBrushEnv {
  /** 経過時間 [s]。ノイズの位相に使う */
  clock: number;
  /** 静けさ 0..1（1 = 誰も動いていない） */
  stillness: number;
  /** 音の大きさ 0..1 */
  audioLevel: number;
}

export interface AutoBrush {
  /** dt 秒だけ筆を進め、墨を置く */
  step(dt: number, env: AutoBrushEnv): void;
  /** いまの一筆をやめて休み、seconds 秒後に次の一筆を始める */
  pause(seconds: number): void;
  /** 和紙を消した時用。最近描いた場所も忘れる */
  reset(seconds: number): void;
  setRegulation(regulation: Regulation): void;
  /** 画面が小さくなった時、筆を画面の中へ戻す */
  fit(width: number, height: number): void;
}

export const createAutoBrush = (options: {
  renderer: InkRenderer;
  noise: Noise;
  settings: () => BrushSettings;
  /** 描く範囲の大きさ（CSS px） */
  size: () => { width: number; height: number };
}): AutoBrush => {
  const { renderer: ink, noise, settings, size } = options;
  let regulation: Regulation = { restScale: 1, strokeScale: 1 };
  const recentCenters: { x: number; y: number }[] = [];
  const brush = {
    x: 0,
    y: 0,
    heading: 0,
    speed: 0,
    ink: 0,
    phase: "rest" as "rest" | "stroke",
    phaseTime: 0,
    phaseDuration: 1.2,
    ending: "harai" as "harai" | "tome",
    curvature: 0,
    dwell: 0,
    travel: 0,
    width: 0,
    seed: Math.random() * 1000,
  };

  /** 新しいフレーズ（ストローク）を始める。最近描いた場所から遠い余白を選ぶ */
  const beginStroke = () => {
    const s = settings();
    const { width: w, height: h } = size();
    let best = { x: w / 2, y: h / 2, score: -1 };
    for (let k = 0; k < 8; k++) {
      const x = w * (0.15 + Math.random() * 0.7);
      const y = h * (0.15 + Math.random() * 0.7);
      let score = Infinity;
      for (const c of recentCenters) score = Math.min(score, Math.hypot(c.x - x, c.y - y));
      if (score > best.score) best = { x, y, score };
    }
    recentCenters.push({ x: best.x, y: best.y });
    if (recentCenters.length > 6) recentCenters.shift();

    brush.x = best.x;
    brush.y = best.y;
    brush.heading = Math.random() * Math.PI * 2;
    brush.speed = 0;
    brush.ink = 1;
    brush.phase = "stroke";
    brush.phaseTime = 0;
    brush.phaseDuration = lerp(s.strokeMin, s.strokeMax, Math.random()) * regulation.strokeScale;
    brush.ending = Math.random() < s.haraiRatio ? "harai" : "tome";
    brush.curvature = (Math.random() - 0.5) * 1.6 * s.curvature;
    brush.dwell = 0;
    brush.travel = 0;
    brush.width = 0;
  };

  const beginRest = (stillness: number) => {
    const s = settings();
    brush.phase = "rest";
    brush.phaseTime = 0;
    brush.phaseDuration = lerp(s.restMin, s.restMax, Math.random()) * regulation.restScale * (1 + (1 - stillness));
  };

  const pause = (seconds: number) => {
    if (brush.phase === "stroke") ink.endStroke(brush.travel);
    brush.phase = "rest";
    brush.phaseTime = 0;
    brush.phaseDuration = seconds;
  };

  return {
    step(dt, { clock, stillness, audioLevel }) {
      const s = settings();
      const scale = ink.scale;
      const d = 1 - stillness;

      brush.phaseTime += dt;
      if (brush.phase === "rest") {
        if (brush.phaseTime >= brush.phaseDuration) beginStroke();
        return;
      }

      const t = brush.phaseTime / brush.phaseDuration;
      const ending = smoothstep(0.8, 1, t);

      // 速度: Perlin Noise による緩急（スウィング）＋ 気配の乱れによる躊躇・擦り切れ
      const vn = noise(clock * 0.35, brush.seed);
      let target = lerp(s.speedMin, s.speedMax, vn * vn) * scale;
      const stall = noise(clock * 1.7, brush.seed + 50);
      if (stall < 0.35) target *= 1 + d * 1.5; // 擦り切れるように走る
      else target *= 1 - d * clamp01(0.4 + stall) * 0.95; // 止まってその場でボケる
      if (brush.ending === "harai") target *= 1 + 2 * ending;
      else target *= 1 - smoothstep(0.8, 0.95, t);
      brush.speed += (target - brush.speed) * follow(dt, 0.35);

      // 方向: 固有の曲率＋ノイズ＋乱れの震え。画面端では中央へ戻る
      let turn =
        (brush.curvature + (noise(clock * 0.25, brush.seed + 100) - 0.5) * 2.4 * s.curvature) * dt +
        d * (Math.random() - 0.5) * 3 * dt;
      const { width: w, height: h } = size();
      const edge = Math.max(
        smoothstep(0.12, 0.02, brush.x / w),
        smoothstep(0.88, 0.98, brush.x / w),
        smoothstep(0.12, 0.02, brush.y / h),
        smoothstep(0.88, 0.98, brush.y / h),
      );
      if (edge > 0) {
        const toCenter = Math.atan2(h / 2 - brush.y, w / 2 - brush.x);
        const diff = Math.atan2(Math.sin(toCenter - brush.heading), Math.cos(toCenter - brush.heading));
        turn += diff * edge * 3 * dt;
      }
      // 太い筆は小さく渦を巻けない。曲がる半径を線幅の MIN_TURN_RADIUS 倍より小さくしない
      if (brush.width > 0) {
        const maxTurn = (Math.max(brush.speed, 1) * dt) / (brush.width * MIN_TURN_RADIUS);
        turn = Math.max(-maxTurn, Math.min(maxTurn, turn));
      }
      brush.heading += turn;

      const x0 = brush.x;
      const y0 = brush.y;
      brush.x += Math.cos(brush.heading) * brush.speed * dt;
      brush.y += Math.sin(brush.heading) * brush.speed * dt;
      const dist = Math.hypot(brush.x - x0, brush.y - y0);

      // 起筆は強く押し、払いでは抜ける
      let envelope = t < 0.06 ? lerp(0.6, 1, t / 0.06) : 1;
      if (brush.ending === "harai") envelope *= 1 - 0.92 * ending;
      // 止めは最後まで押さえたまま、筆先の丸みで終える（急に細くすると斜めに切れて見える）
      else envelope *= 1 - 0.25 * smoothstep(0.9, 1, t);

      const state = brushDynamics(
        {
          speedNorm: brush.speed / (400 * scale),
          stillness,
          ink: brush.ink,
          audioLevel,
          envelope,
          grain: noise(clock * 0.9, brush.seed + 200),
        },
        s,
      );

      const width = ink.widthFor(state.pressure);
      const prevWidth = brush.width || width;

      ink.drawSegment(x0, y0, brush.x, brush.y, prevWidth, width, brush.travel, state, brush);

      brush.dwell = brush.speed < 12 * scale ? brush.dwell + dt : Math.max(0, brush.dwell - dt * 2);
      ink.drawBleed(brush.x, brush.y, width, state, brush);

      brush.travel += dist;
      brush.width = width;
      brush.ink = clamp01(
        brush.ink -
          (dist / Math.max(0.4, scale)) * (0.00045 + 0.0006 * d) * (0.5 + state.pressure) * s.inkUsage -
          dt * 0.02 * state.bleed,
      );

      if (t >= 1 || brush.ink < 0.03) {
        ink.endStroke(brush.travel);
        beginRest(stillness);
      }
    },

    pause,

    reset(seconds) {
      recentCenters.length = 0;
      pause(seconds);
    },

    setRegulation(r) {
      regulation = r;
    },

    fit(width, height) {
      brush.x = Math.min(brush.x, width);
      brush.y = Math.min(brush.y, height);
    },
  };
};

/** 墨の層を一定間隔で縮小して読み、余白の量から筆の休み方を決める */
export const createCoverageMonitor = (source: HTMLCanvasElement) => {
  const sampler = document.createElement("canvas");
  const ctx = sampler.getContext("2d", { willReadFrequently: true });
  let acc = 0;
  return {
    /** 読む時期が来ていれば新しい倍率を、まだなら null を返す */
    sample(dtMs: number, target: number): Regulation | null {
      acc += dtMs;
      if (acc < COVERAGE.intervalMs || !ctx) return null;
      acc = 0;
      const sw = COVERAGE.sampleWidth;
      const sh = Math.max(1, Math.round((sw * source.height) / Math.max(1, source.width)));
      sampler.width = sw;
      sampler.height = sh;
      ctx.drawImage(source, 0, 0, sw, sh);
      return coverageRegulation(measureCoverage(ctx.getImageData(0, 0, sw, sh).data), target);
    },
  };
};
