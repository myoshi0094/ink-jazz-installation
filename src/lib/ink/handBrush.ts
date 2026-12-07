/**
 * 手で動かす筆。ドラッグした通りに墨を置き、タップで点、押さえて止めるとにじみ、勢いよく離すと払いになる。
 * エディタの「手で描く」と、記録した筆運びの再生（書き出したスケッチ含む）が同じこの処理で描く。
 */

import { brushDynamics } from "./dynamics";
import { clamp01, follow, lerp } from "./math";
import { createNoise, seededRandom, type Noise } from "./noise";
import type { InkRenderer } from "./renderer";
import type { BrushSettings } from "./settings";

/** 押さえたままこの秒数止めると、墨がにじみ始める（置いた瞬間はにじませない） */
export const HOLD_BLEED_S = 0.5;
/** この速さ（900px 基準 px/s）で筆が最も細く走る。マウスは自動の筆より速く動くため大きめに取る */
const HAND_SPEED_REF = 1000;

export interface HandBrush {
  /** 筆が紙に触れているか */
  readonly active: boolean;
  /** 筆を置く。座標は CSS px、時刻は ms、筆圧はペンなら 0..1、それ以外は null。seed で毛並みとにじみが決まる */
  down(x: number, y: number, t: number, pressure: number | null, seed: number): void;
  move(x: number, y: number, t: number, pressure: number | null): void;
  /** 筆を離す */
  up(): void;
  /** 毎フレーム呼ぶ。押さえたまま止めている間は、墨がその場でにじみ広がる */
  idle(dt: number, nowMs: number): void;
}

export const createHandBrush = (options: {
  renderer: InkRenderer;
  settings: () => BrushSettings;
  /** 音の大きさ 0..1。筆圧がわずかに音に乗る */
  audioLevel: () => number;
}): HandBrush => {
  const { renderer: ink, settings, audioLevel } = options;
  const hand = {
    active: false,
    x: 0,
    y: 0,
    speed: 0,
    ink: 1,
    dwell: 0,
    travel: 0,
    width: 0,
    heading: 0,
    downMs: 0,
    lastMs: 0,
    /** ペンの筆圧 0..1。マウスでは null */
    pressure: null as number | null,
    rand: Math.random,
    grain: createNoise() as Noise,
  };

  /** 筆圧の抑揚。置いてからの時間に沿ってゆっくり揺れる */
  const grainAt = () => hand.grain(((hand.lastMs - hand.downMs) / 1000) * 0.9, 200);

  /** 手の速さ・筆圧から筆の状態を求め、(hand.x, hand.y)→(x, y) に墨を置く */
  const stroke = (x: number, y: number, envelopeScale: number) => {
    const s = settings();
    const scale = ink.scale;
    const dist = Math.hypot(x - hand.x, y - hand.y);
    // 置いた直後は強く押し、ペンなら実際の筆圧で太さが変わる
    const press = hand.pressure === null ? 1 : lerp(0.2, 1, hand.pressure);
    const envelope = (hand.travel < 24 * scale ? lerp(0.6, 1, hand.travel / (24 * scale)) : 1) * press * envelopeScale;
    const state = brushDynamics(
      {
        speedNorm: hand.speed / (HAND_SPEED_REF * scale),
        stillness: 1,
        ink: hand.ink,
        audioLevel: audioLevel(),
        envelope,
        grain: grainAt(),
      },
      s,
    );
    // 穂は急には太さを変えられない。進んだ距離に応じて目標の太さへ寄せる
    const targetWidth = ink.widthFor(state.pressure);
    const prevWidth = hand.width || targetWidth;
    const width = prevWidth + (targetWidth - prevWidth) * (1 - Math.exp(-dist / (14 * scale)));
    ink.drawSegment(hand.x, hand.y, x, y, prevWidth, width, hand.travel, state, hand);
    // 置いた直後の滞留ではにじませない。走り出した後の溜めと、意図して止めた時だけにじむ
    if (hand.travel > 24 * scale || hand.dwell >= HOLD_BLEED_S) ink.drawBleed(x, y, width, state, hand);
    hand.travel += dist;
    hand.width = width;
    hand.x = x;
    hand.y = y;
    // 墨は減ってかすれていくが、筆を置き直すまで完全には切らさない
    hand.ink = Math.max(
      0.05,
      clamp01(hand.ink - (dist / Math.max(0.4, scale)) * 0.00045 * (0.5 + state.pressure) * s.inkUsage),
    );
  };

  return {
    get active() {
      return hand.active;
    },

    down(x, y, t, pressure, seed) {
      // 筆画ごとに毛並みとにじみの乱数を決め直す（同じ seed なら同じ筆致になる）
      ink.reseed(seed);
      const rand = seededRandom(seed + 1);
      Object.assign(hand, {
        active: true,
        x,
        y,
        speed: 0,
        ink: 1,
        dwell: 0,
        travel: 0,
        width: 0,
        downMs: t,
        lastMs: t,
        pressure,
        rand,
        grain: createNoise(seededRandom(seed + 2)),
      });
    },

    move(x, y, t, pressure) {
      if (!hand.active) return;
      const dist = Math.hypot(x - hand.x, y - hand.y);
      if (dist < 0.5) return;
      const dt = Math.max(1, t - hand.lastMs) / 1000;
      hand.lastMs = t;
      hand.speed += (dist / dt - hand.speed) * follow(dt, 0.05);
      hand.heading = Math.atan2(y - hand.y, x - hand.x);
      hand.pressure = pressure;
      stroke(x, y, 1);
    },

    up() {
      if (!hand.active) return;
      hand.active = false;
      const scale = ink.scale;
      // ほとんど動かさずに離したら（タップ）、筆先を置いて押し込む「点」を打つ
      if (hand.travel < 4 * scale) {
        const press = hand.pressure === null ? 1 : lerp(0.3, 1, hand.pressure);
        const state = brushDynamics(
          { speedNorm: 0, stillness: 1, ink: hand.ink, audioLevel: audioLevel(), envelope: 0.85 * press, grain: 0.5 },
          settings(),
        );
        const size = Math.max(6 * scale, ink.widthFor(state.pressure) * 1.1);
        ink.drawDot(hand.x, hand.y, size, Math.PI * 0.3 + (hand.rand() - 0.5) * 0.5, state, hand);
        return;
      }
      // 勢いよく離したら、進んでいた向きに穂先を抜いて「払い」にする。ゆっくり離せば「止め」
      if (hand.speed >= 450 * scale && hand.travel >= 10 * scale) {
        const len = Math.min(hand.speed * 0.05, 90 * scale);
        const steps = Math.max(2, Math.ceil(len / (3 * scale)));
        for (let k = 1; k <= steps; k++) {
          const f = k / steps;
          stroke(
            hand.x + Math.cos(hand.heading) * (len / steps),
            hand.y + Math.sin(hand.heading) * (len / steps),
            Math.pow(1 - f, 1.5),
          );
        }
      }
      ink.endStroke(hand.travel);
    },

    idle(dt, nowMs) {
      if (!hand.active) return;
      const scale = ink.scale;
      if (nowMs - hand.lastMs > 40) hand.speed *= Math.exp(-dt / 0.08);
      hand.dwell = hand.speed < 12 * scale ? hand.dwell + dt : Math.max(0, hand.dwell - dt * 2);
      if (hand.speed > 12 * scale || hand.dwell < HOLD_BLEED_S) return;
      const state = brushDynamics(
        { speedNorm: 0, stillness: 1, ink: hand.ink, audioLevel: audioLevel(), envelope: 1, grain: 0.5 },
        settings(),
      );
      ink.drawBleed(hand.x, hand.y, hand.width || ink.widthFor(state.pressure), state, hand);
      hand.ink = clamp01(hand.ink - dt * 0.02 * state.bleed);
    },
  };
};
