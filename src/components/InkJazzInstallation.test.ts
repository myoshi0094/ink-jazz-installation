import { describe, expect, it } from "vitest";
import {
  addMotion,
  audioParams,
  brushDynamics,
  createPresence,
  coverageRegulation,
  measureCoverage,
  stepPresence,
  stillnessOf,
  type BrushInput,
  type PresenceState,
} from "./InkJazzInstallation";

const run = (s: PresenceState, seconds: number, motionPerFrame = 0, dt = 1 / 60) => {
  let state = s;
  for (let t = 0; t < seconds; t += dt) {
    if (motionPerFrame) state = addMotion(state, motionPerFrame);
    state = stepPresence(state, dt);
  }
  return state;
};

describe("気配スコア", () => {
  it("初期状態は完全な静寂", () => {
    expect(stillnessOf(createPresence())).toBe(1);
  });

  it("動き続けると静けさが大きく下がる", () => {
    // 画面対角の 0.5 倍/秒で動かす
    const s = run(createPresence(), 1, 0.5 / 60);
    expect(stillnessOf(s)).toBeLessThan(0.2);
  });

  it("乱れは速く立ち上がり、静けさはゆっくり戻る", () => {
    const disturbed = run(createPresence(), 1, 0.5 / 60);
    const afterHalf = run(disturbed, 0.5);
    const afterLong = run(disturbed, 12);
    expect(stillnessOf(afterHalf)).toBeLessThan(0.5);
    expect(stillnessOf(afterLong)).toBeGreaterThan(0.95);
  });

  it("負の移動量は無視し、値は 0..1 に収まる", () => {
    const s = stepPresence(addMotion(createPresence(), -5), 1 / 60);
    expect(s.disturbance).toBe(0);
    const big = run(createPresence(), 2, 10);
    expect(big.disturbance).toBeLessThanOrEqual(1);
    expect(big.disturbance).toBeGreaterThan(0.99);
  });

  it("dt が大きくても発散しない", () => {
    const s = stepPresence(addMotion(createPresence(), 1), 10);
    expect(s.disturbance).toBeGreaterThanOrEqual(0);
    expect(s.disturbance).toBeLessThanOrEqual(1);
  });
});

describe("音のマッピング", () => {
  it("完全な静寂では本来の速さ・音量・音色", () => {
    const p = audioParams(1);
    expect(p.playbackRate).toBeCloseTo(1);
    expect(p.gainDb).toBeCloseTo(0);
    expect(p.cutoffHz).toBeCloseTo(18000);
  });

  it("揺らぎでテンポが遅く、音量が下がる", () => {
    const p = audioParams(0);
    expect(p.playbackRate).toBeCloseTo(0.62);
    expect(p.gainDb).toBeCloseTo(-20);
    expect(p.cutoffHz).toBeCloseTo(900);
  });

  it("静けさに対して単調増加し、範囲外入力はクランプされる", () => {
    let prev = audioParams(0);
    for (let s = 0.1; s <= 1.0001; s += 0.1) {
      const cur = audioParams(s);
      expect(cur.playbackRate).toBeGreaterThanOrEqual(prev.playbackRate);
      expect(cur.gainDb).toBeGreaterThanOrEqual(prev.gainDb);
      expect(cur.cutoffHz).toBeGreaterThanOrEqual(prev.cutoffHz);
      prev = cur;
    }
    expect(audioParams(2)).toEqual(audioParams(1));
    expect(audioParams(-1)).toEqual(audioParams(0));
  });
});

describe("筆の動力学", () => {
  const base: BrushInput = {
    speedNorm: 0.3,
    stillness: 1,
    ink: 1,
    audioLevel: 0.5,
    envelope: 1,
    grain: 0.5,
  };

  it("静寂で遅い筆はにじみ、かすれない", () => {
    const s = brushDynamics({ ...base, speedNorm: 0.05 });
    expect(s.bleed).toBeGreaterThan(0.8);
    expect(s.dryness).toBe(0);
  });

  it("速い筆はかすれ、にじまない", () => {
    const s = brushDynamics({ ...base, speedNorm: 1 });
    expect(s.dryness).toBeGreaterThan(0.5);
    expect(s.bleed).toBe(0);
  });

  it("気配が揺らぐと、同じ速さでもかすれが増え、にじみが減る", () => {
    const calm = brushDynamics(base);
    const moved = brushDynamics({ ...base, stillness: 0 });
    expect(moved.dryness).toBeGreaterThan(calm.dryness + 0.5);
    expect(moved.bleed).toBeLessThan(calm.bleed * 0.5);
  });

  it("墨が減るとかすれる", () => {
    expect(brushDynamics({ ...base, ink: 0.1 }).dryness).toBeGreaterThan(
      brushDynamics(base).dryness,
    );
  });

  it("速いほど細く（穂先）、音が強いほど太く（腹）なる", () => {
    expect(brushDynamics({ ...base, speedNorm: 1 }).pressure).toBeLessThan(
      brushDynamics({ ...base, speedNorm: 0 }).pressure,
    );
    expect(brushDynamics({ ...base, audioLevel: 1 }).pressure).toBeGreaterThan(
      brushDynamics({ ...base, audioLevel: 0 }).pressure,
    );
  });

  it("エンベロープ 0 では筆が紙から離れる", () => {
    expect(brushDynamics({ ...base, envelope: 0 }).pressure).toBe(0);
  });

  it("どんな入力でも 0..1 に収まる", () => {
    for (let k = 0; k < 500; k++) {
      const r = () => Math.random() * 3 - 1;
      const s = brushDynamics({
        speedNorm: r(),
        stillness: r(),
        ink: r(),
        audioLevel: r(),
        envelope: r(),
        grain: r(),
      });
      for (const v of [s.pressure, s.dryness, s.bleed]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("余白の保証", () => {
  const pixels = (dark: number, total: number) => {
    const a = new Uint8ClampedArray(total * 4);
    for (let k = 0; k < total; k++) {
      const v = k < dark ? 20 : 250;
      a.set([v, v, v, 255], k * 4);
    }
    return a;
  };

  it("被覆率を測る", () => {
    expect(measureCoverage(pixels(0, 100))).toBe(0);
    expect(measureCoverage(pixels(7, 100))).toBeCloseTo(0.07);
    expect(measureCoverage(new Uint8ClampedArray(0))).toBe(0);
  });

  it("目標以下では何もしない", () => {
    expect(coverageRegulation(0.03)).toEqual({ restScale: 1, strokeScale: 1 });
  });

  it("超えると休符が伸び、フレーズが縮む", () => {
    const r = coverageRegulation(0.12);
    expect(r.restScale).toBeGreaterThan(3);
    expect(r.strokeScale).toBeLessThan(0.5);
  });
});
