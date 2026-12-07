/** 気配・音・筆・余白の純粋関数。描画や DOM に依存しないので単体テストできる */

import { clamp01, follow, lerp } from "./math";

export const PRESENCE = {
  /** 運動エネルギーの減衰時定数 [s] */
  energyTau: 0.35,
  /** 乱れが立ち上がる速さ [s] */
  riseTau: 0.15,
  /** 静けさが戻る遅さ [s] */
  fallTau: 2.5,
  /** この運動エネルギー（画面対角で正規化）で乱れが飽和する */
  energyRef: 0.06,
} as const;

export const FADE = {
  /** 乗法的な減衰: この間隔ごとに白をこのアルファで重ねる */
  multiplyIntervalMs: 1000,
  multiplyAlpha: 0.012,
  /** 線形の減衰: この間隔ごとに RGB を +1 加算（8bit 丸めによる残像を確実に消す） */
  additiveIntervalMs: 2000,
} as const;

export const COVERAGE = {
  /** 被覆率がこれを超えると描く量を抑える（余白 9 割以上を保つ） */
  target: 0.06,
  /** 測定間隔 [ms] と縮小幅 [px] */
  intervalMs: 2000,
  sampleWidth: 96,
  /** これより暗い画素を「墨がある」とみなす（0-255 の輝度） */
  darkThreshold: 200,
} as const;

/* ───────────── 気配 ───────────── */

export interface PresenceState {
  /** 直近の運動エネルギー（画面対角で正規化した移動量の減衰和） */
  energy: number;
  /** 気配の乱れ 0..1（静けさ = 1 - disturbance） */
  disturbance: number;
}

export interface PresenceTuning {
  /** 感度の倍率（大きいほど小さな動きで乱れる） */
  sensitivity: number;
  /** 静けさが戻る時定数 [s] */
  calmTime: number;
}

export const createPresence = (): PresenceState => ({ energy: 0, disturbance: 0 });

/** 気配センサーからの移動量（画面対角で正規化）を加える */
export const addMotion = (s: PresenceState, normalizedDistance: number): PresenceState => ({
  ...s,
  energy: s.energy + Math.max(0, normalizedDistance),
});

/** 気配スコアを dt 秒進める。乱れは速く立ち上がり、静けさはゆっくり戻る（非対称な一次遅れ） */
export const stepPresence = (
  s: PresenceState,
  dt: number,
  tuning: PresenceTuning = { sensitivity: 1, calmTime: PRESENCE.fallTau },
): PresenceState => {
  const energy = s.energy * Math.exp(-dt / PRESENCE.energyTau);
  const motion = clamp01((energy * tuning.sensitivity) / PRESENCE.energyRef);
  const tau = motion > s.disturbance ? PRESENCE.riseTau : tuning.calmTime;
  const disturbance = clamp01(s.disturbance + (motion - s.disturbance) * follow(dt, tau));
  return { energy, disturbance };
};

export const stillnessOf = (s: PresenceState): number => 1 - s.disturbance;

/* ───────────── 音 ───────────── */

export interface AudioParams {
  playbackRate: number;
  gainDb: number;
  cutoffHz: number;
}

/** 静けさ → 音。静寂で本来の速さと音量、揺らぎで遅く・小さく・遠く（こもる）なる */
export const audioParams = (stillness: number): AudioParams => {
  const t = Math.pow(clamp01(stillness), 1.5);
  return {
    playbackRate: lerp(0.62, 1, t),
    gainDb: 20 * Math.log10(lerp(0.1, 1, t)),
    cutoffHz: 900 * Math.pow(18000 / 900, t),
  };
};

/* ───────────── 筆 ───────────── */

export interface BrushInput {
  /** 筆の速さ（基準速度で正規化）0..1 */
  speedNorm: number;
  /** 気配の静けさ 0..1 */
  stillness: number;
  /** 筆に残った墨の量 0..1 */
  ink: number;
  /** 音の強さ 0..1 */
  audioLevel: number;
  /** 起筆〜終筆の筆圧エンベロープ 0..1 */
  envelope: number;
  /** 筆圧の抑揚（ゆっくりした Perlin Noise）0..1 */
  grain: number;
}

export interface BrushState {
  /** 筆圧 0..1（0 = 穂先だけ、1 = 筆の腹まで） */
  pressure: number;
  /** 乾き（かすれ）0..1 */
  dryness: number;
  /** にじみ 0..1 */
  bleed: number;
}

/** エディタで調整する筆の癖 */
export interface BrushTuning {
  /** 筆圧の倍率 */
  pressure: number;
  /** かすれの偏り（加算） */
  dryness: number;
  /** にじみの倍率 */
  bleed: number;
}

export const NEUTRAL_TUNING: BrushTuning = { pressure: 1, dryness: 0, bleed: 1 };

/**
 * 筆の動力学。
 * 遅い・静か・墨たっぷり → 腹で押し、潤ってにじむ。
 * 速い・乱れ・墨切れ     → 穂先で走り、かすれる。
 */
export const brushDynamics = (i: BrushInput, tuning: BrushTuning = NEUTRAL_TUNING): BrushState => {
  const u = clamp01(i.speedNorm);
  const s = clamp01(i.stillness);
  const d = 1 - s;
  const ink = clamp01(i.ink);
  const pressure = clamp01(
    clamp01(i.envelope) *
      (0.3 + 0.7 * Math.pow(1 - u, 0.8)) *
      (0.75 + 0.5 * clamp01(i.audioLevel)) *
      (0.6 + 0.65 * clamp01(i.grain)) *
      tuning.pressure,
  );
  const dryness = clamp01(
    0.55 * u + 0.75 * d + 0.6 * Math.pow(1 - ink, 1.5) - 0.3 * s * (1 - u) + tuning.dryness,
  );
  const bleed = clamp01(
    (1 - u) * (1 - u) * (0.35 + 0.65 * s) * ink * (1 - 0.6 * d) * tuning.bleed,
  );
  return { pressure, dryness, bleed };
};

/* ───────────── 余白 ───────────── */

/** RGBA 画素列から「墨がある」画素の比率を求める */
export const measureCoverage = (
  rgba: ArrayLike<number>,
  darkThreshold: number = COVERAGE.darkThreshold,
): number => {
  const n = Math.floor(rgba.length / 4);
  if (n === 0) return 0;
  let dark = 0;
  for (let k = 0; k < n; k++) {
    const o = k * 4;
    const luma = 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
    if (luma < darkThreshold) dark++;
  }
  return dark / n;
};

/** 被覆率が目標を超えたら休符を長く、フレーズを短くする */
export const coverageRegulation = (
  coverage: number,
  target: number = COVERAGE.target,
): { restScale: number; strokeScale: number } => {
  const excess = Math.max(0, coverage - target);
  return { restScale: 1 + excess * 60, strokeScale: 1 / (1 + excess * 30) };
};
