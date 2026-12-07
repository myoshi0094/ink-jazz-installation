/**
 * 曲の解析。Claude は音を聞けないので、ブラウザで曲から「時間の骨組み」を取り出して伝える。
 * - テンポと拍の位置（音の立ち上がりの周期から）
 * - 強弱の移り変わり（0.5 秒ごとの音量を 0..1 に）
 * - 盛り上がりの区切り（強弱が大きく変わる所で曲を分け、小節の頭にそろえる）
 *
 * 解析の計算はブラウザに依存しない（テストできる）。曲の読み込みだけがブラウザの Web Audio を使う。
 * 書き出した p5.js スケッチにも入るので、zod などには依存させない。
 */

import { clamp } from "./math";

export interface MusicSection {
  /** 始まりと終わり [s] */
  start: number;
  end: number;
  /** この区切りの平均の強さ 0..1 */
  energy: number;
  level: "quiet" | "medium" | "loud";
}

export interface MusicAnalysis {
  /** 曲の長さ [s] */
  duration: number;
  /** テンポ（1 分あたりの拍の数） */
  bpm: number;
  /** 最初の拍の時刻 [s] */
  beatOffset: number;
  /** 1 小節の拍の数 */
  beatsPerBar: number;
  /** energy の時間の刻み [s] */
  energyStep: number;
  /** 強弱の移り変わり 0..1 */
  energy: number[];
  sections: MusicSection[];
}

export const MUSIC_LIMITS = {
  /** 読み込める曲の長さ [s] */
  duration: 20 * 60,
  /** 読み込めるファイルの大きさ [byte] */
  fileBytes: 40 * 1024 * 1024,
  bpm: { min: 40, max: 240 },
  sections: 32,
} as const;

const ENERGY_STEP = 0.5;
/** 解析に使う標本化周波数（元の音を間引く） */
const TARGET_RATE = 11025;
const FRAME = 512;
const HOP = 256;
/** 立ち上がりのフレームの始まりから、実際の打音までのずれ [標本] */
const ONSET_DELAY = FRAME - HOP / 2;


const quantile = (values: number[], q: number) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
};

const levelOf = (energy: number): MusicSection["level"] => (energy < 0.35 ? "quiet" : energy < 0.65 ? "medium" : "loud");

/** 音を間引いて解析しやすくする（ブロックの平均） */
const downsample = (samples: Float32Array, sampleRate: number) => {
  const factor = Math.max(1, Math.round(sampleRate / TARGET_RATE));
  const out = new Float32Array(Math.floor(samples.length / factor));
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (let k = 0; k < factor; k++) sum += samples[i * factor + k];
    out[i] = sum / factor;
  }
  return { data: out, rate: sampleRate / factor };
};

/** 音の立ち上がりの強さ（音量が急に増えた量）を、短い区間ごとに求める */
const onsetEnvelope = (data: Float32Array) => {
  const frames = Math.max(0, Math.floor((data.length - FRAME) / HOP) + 1);
  const loud = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const start = f * HOP;
    for (let i = 0; i < FRAME; i++) sum += data[start + i] * data[start + i];
    loud[f] = Math.log1p(1000 * Math.sqrt(sum / FRAME));
  }
  const onset = new Float32Array(frames);
  for (let f = 1; f < frames; f++) onset[f] = Math.max(0, loud[f] - loud[f - 1]);
  // 周りの平均を引いて、曲全体の音量の変化に引きずられないようにする
  const win = 20;
  const out = new Float32Array(frames);
  let acc = 0;
  for (let f = 0; f < frames; f++) {
    acc += onset[f];
    if (f >= win) acc -= onset[f - win];
    const mean = acc / Math.min(f + 1, win);
    out[f] = Math.max(0, onset[f] - mean);
  }
  return out;
};

/** 立ち上がりの周期からテンポを求める。速すぎ・遅すぎは 120 前後を好むように重みを付ける */
const estimateTempo = (onset: Float32Array, hopSec: number) => {
  const n = onset.length;
  let best = { bpm: 120, score: -Infinity, lag: 60 / (120 * hopSec) };
  if (n < 16) return best;
  const minLag = Math.max(2, Math.floor(60 / (MUSIC_LIMITS.bpm.max * hopSec)));
  const maxLag = Math.min(n - 2, Math.ceil(60 / (MUSIC_LIMITS.bpm.min * hopSec)));
  const scores = new Float64Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i + lag < n; i++) sum += onset[i] * onset[i + lag];
    scores[lag] = sum / (n - lag);
  }
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = 60 / (lag * hopSec);
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    const score = scores[lag] * prior;
    if (score > best.score) best = { bpm, score, lag };
  }
  // 前後の値で山の頂を補間して、刻みより細かいテンポにする
  const l = Math.round(best.lag);
  if (l > minLag && l < maxLag) {
    const a = scores[l - 1];
    const b = scores[l];
    const c = scores[l + 1];
    const denom = a - 2 * b + c;
    const shift = denom !== 0 ? clamp((0.5 * (a - c)) / denom, -0.5, 0.5) : 0;
    const lag = l + shift;
    best = { ...best, lag, bpm: 60 / (lag * hopSec) };
  }
  return best;
};

/** 周期 period・位置 offset（フレーム）の拍の上に、立ち上がりがどれだけ乗るか */
const combScore = (onset: Float32Array, period: number, offset: number) => {
  let score = 0;
  let n = 0;
  for (let t = offset; t < onset.length - 1; t += period) {
    const i = Math.floor(t);
    const f = t - i;
    score += onset[i] * (1 - f) + onset[i + 1] * f;
    n++;
  }
  return n ? score / n : 0;
};

/**
 * 大まかなテンポの前後 ±3% で、テンポと拍の位置を同時に細かく探す。
 * テンポがわずかでもずれると曲の後半で拍がずれていくので、曲全体の拍に最もよく乗る組を選ぶ
 */
const refineBeat = (onset: Float32Array, lag: number) => {
  let best = { period: lag, offset: 0, score: -Infinity };
  for (let period = lag * 0.97; period <= lag * 1.03; period += 0.01) {
    for (let offset = 0; offset < period; offset += 0.25) {
      const score = combScore(onset, period, offset);
      if (score > best.score) best = { period, offset, score };
    }
  }
  return best;
};

/** 0.5 秒ごとの音の強さを、曲の中での相対的な強さ 0..1 にする */
const energyCurve = (data: Float32Array, rate: number) => {
  const step = Math.max(1, Math.round(ENERGY_STEP * rate));
  const raw: number[] = [];
  for (let start = 0; start < data.length; start += step) {
    let sum = 0;
    const end = Math.min(data.length, start + step);
    for (let i = start; i < end; i++) sum += data[i] * data[i];
    raw.push(Math.log10(Math.sqrt(sum / Math.max(1, end - start)) + 1e-6));
  }
  const lo = quantile(raw, 0.1);
  const hi = quantile(raw, 0.95);
  const range = Math.max(1e-6, hi - lo);
  return raw.map((v) => Math.round(clamp((v - lo) / range, 0, 1) * 1000) / 1000);
};

/** 強弱が大きく変わる所で曲を区切る。区切りは小節の頭にそろえ、短すぎる区切りは作らない */
export const findSections = (
  energy: number[],
  duration: number,
  beat: { bpm: number; beatOffset: number; beatsPerBar: number },
): MusicSection[] => {
  const half = 8; // 前後 4 秒ずつを比べる
  const minLen = 16; // 8 秒より短い区切りは作らない
  const mean = (a: number, b: number) => {
    let sum = 0;
    let n = 0;
    for (let i = Math.max(0, a); i < Math.min(energy.length, b); i++) {
      sum += energy[i];
      n++;
    }
    return n ? sum / n : 0;
  };
  const diff = energy.map((_, i) => Math.abs(mean(i - half, i) - mean(i, i + half)));
  const cuts: number[] = [];
  for (let i = half; i < energy.length - half; i++) {
    const isPeak = diff[i] >= diff[i - 1] && diff[i] >= diff[i + 1];
    if (!isPeak || diff[i] < 0.18) continue;
    const last = cuts[cuts.length - 1] ?? 0;
    if (i - last < minLen) {
      // 近すぎる区切りは、変化の大きい方を残す
      if (cuts.length && diff[i] > diff[last]) cuts[cuts.length - 1] = i;
      continue;
    }
    cuts.push(i);
  }
  if (cuts.length && energy.length - cuts[cuts.length - 1] < minLen) cuts.pop();

  const bar = (60 / beat.bpm) * beat.beatsPerBar;
  const toBar = (t: number) => {
    const k = Math.round((t - beat.beatOffset) / bar);
    return clamp(beat.beatOffset + k * bar, 0, duration);
  };
  const bounds = [0, ...cuts.map((i) => toBar(i * ENERGY_STEP)), duration].filter(
    (t, i, all) => i === 0 || t - all[i - 1] > 1,
  );
  const sections: MusicSection[] = [];
  for (let i = 0; i < bounds.length - 1 && sections.length < MUSIC_LIMITS.sections; i++) {
    const start = bounds[i];
    const end = i === bounds.length - 2 ? duration : bounds[i + 1];
    const e = Math.round(mean(Math.floor(start / ENERGY_STEP), Math.ceil(end / ENERGY_STEP)) * 100) / 100;
    sections.push({ start: Math.round(start * 100) / 100, end: Math.round(end * 100) / 100, energy: e, level: levelOf(e) });
  }
  return sections.length ? sections : [{ start: 0, end: duration, energy: 0.5, level: "medium" }];
};

/** 曲の音（モノラル）を解析する */
export const analyzeSamples = (samples: Float32Array, sampleRate: number): MusicAnalysis => {
  const duration = samples.length / sampleRate;
  const { data, rate } = downsample(samples, sampleRate);
  const hopSec = HOP / rate;
  const onset = onsetEnvelope(data);
  const tempo = estimateTempo(onset, hopSec);
  const beat0 = refineBeat(onset, tempo.lag);
  const bpm = Math.round((60 / (beat0.period * hopSec)) * 10) / 10;
  // 立ち上がりは、打音がフレームの後ろの方に入った時に最も大きくなる
  const beatOffset = Math.round((beat0.offset * hopSec + ONSET_DELAY / rate) * 1000) / 1000;
  const energy = energyCurve(data, rate);
  const beat = { bpm, beatOffset: beatOffset % (60 / bpm), beatsPerBar: 4 };
  return {
    duration: Math.round(duration * 1000) / 1000,
    ...beat,
    energyStep: ENERGY_STEP,
    energy,
    sections: findSections(energy, duration, beat),
  };
};

/** テンポを自分で直す。拍の位置と区切りを、新しいテンポの小節にそろえ直す */
export const withBpm = (a: MusicAnalysis, bpm: number): MusicAnalysis => {
  const next = Math.round(clamp(bpm, MUSIC_LIMITS.bpm.min, MUSIC_LIMITS.bpm.max) * 10) / 10;
  const beat = { bpm: next, beatOffset: a.beatOffset % (60 / next), beatsPerBar: a.beatsPerBar };
  return { ...a, ...beat, sections: findSections(a.energy, a.duration, beat) };
};

/** 保存データや読み込んだ JSON を、使える解析結果に整える */
export const parseMusicAnalysis = (input: unknown): MusicAnalysis | null => {
  if (!input || typeof input !== "object") return null;
  const r = input as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : NaN);
  const duration = num(r.duration);
  const bpm = num(r.bpm);
  if (!(duration > 0) || duration > MUSIC_LIMITS.duration || !(bpm > 0)) return null;
  const energy = (Array.isArray(r.energy) ? r.energy : [])
    .slice(0, Math.ceil(MUSIC_LIMITS.duration / ENERGY_STEP))
    .map((v) => clamp(Number.isFinite(num(v)) ? num(v) : 0, 0, 1));
  const sections = (Array.isArray(r.sections) ? r.sections : [])
    .slice(0, MUSIC_LIMITS.sections)
    .map((s) => s as Record<string, unknown>)
    .map((s) => {
      const start = clamp(num(s.start) || 0, 0, duration);
      const end = clamp(Number.isFinite(num(s.end)) ? num(s.end) : duration, start, duration);
      const e = clamp(Number.isFinite(num(s.energy)) ? num(s.energy) : 0.5, 0, 1);
      return { start, end, energy: e, level: levelOf(e) };
    });
  const b = clamp(bpm, MUSIC_LIMITS.bpm.min, MUSIC_LIMITS.bpm.max);
  return {
    duration,
    bpm: b,
    beatOffset: clamp(num(r.beatOffset) || 0, 0, 60 / b),
    beatsPerBar: clamp(Math.round(num(r.beatsPerBar) || 4), 2, 12),
    energyStep: ENERGY_STEP,
    energy,
    sections: sections.length ? sections : [{ start: 0, end: duration, energy: 0.5, level: "medium" }],
  };
};

/** 1 拍の長さ [s] */
export const beatSeconds = (a: Pick<MusicAnalysis, "bpm">): number => 60 / a.bpm;

/** いちばん近い拍の時刻 */
export const snapToBeat = (a: MusicAnalysis, t: number): number => {
  const b = beatSeconds(a);
  const k = Math.round((t - a.beatOffset) / b);
  return clamp(a.beatOffset + Math.max(0, k) * b, 0, a.duration);
};

/** 時刻 t の音の強さ 0..1（energy を線形補間） */
export const loudnessAt = (a: MusicAnalysis, t: number): number => {
  if (a.energy.length === 0) return 0.5;
  const x = clamp(t / a.energyStep, 0, a.energy.length - 1);
  const i = Math.floor(x);
  const f = x - i;
  return a.energy[i] * (1 - f) + (a.energy[Math.min(a.energy.length - 1, i + 1)] ?? a.energy[i]) * f;
};

const LEVEL_LABEL: Record<MusicSection["level"], string> = { quiet: "静か", medium: "中くらい", loud: "強い" };

/** AI に伝える曲の骨組み（文章） */
export const describeMusic = (a: MusicAnalysis): string => {
  const bar = beatSeconds(a) * a.beatsPerBar;
  const fmt = (t: number) => t.toFixed(1);
  const lines = [
    `長さ: ${fmt(a.duration)} 秒`,
    `テンポ: ${a.bpm} BPM（1 拍 ${beatSeconds(a).toFixed(3)} 秒、${a.beatsPerBar} 拍子で 1 小節 ${bar.toFixed(2)} 秒）`,
    `最初の拍: ${a.beatOffset.toFixed(3)} 秒`,
    "曲の構成（強さは 0〜1）:",
    ...a.sections.map(
      (s, i) => `- 区切り ${i + 1}: ${fmt(s.start)}〜${fmt(s.end)} 秒、${LEVEL_LABEL[s.level]}（強さ ${s.energy.toFixed(2)}）`,
    ),
  ];
  // 強弱の移り変わりを 2 秒ごとに間引いて添える
  const every = Math.max(1, Math.round(2 / a.energyStep));
  const curve: string[] = [];
  for (let i = 0; i < a.energy.length; i += every) curve.push(a.energy[i].toFixed(2));
  lines.push(`強弱の移り変わり（2 秒ごと、0〜1）: ${curve.join(" ")}`);
  return lines.join("\n");
};

/* ───────────── ブラウザでの読み込み ───────────── */

/** 曲のファイルを読み、モノラルの音にする（ブラウザのみ） */
export const decodeAudioFile = async (file: Blob): Promise<{ samples: Float32Array; sampleRate: number }> => {
  const buffer = await file.arrayBuffer();
  // 再生はしないので、出力の無い文脈で読む
  const ctx = new OfflineAudioContext(1, 1, 44100);
  const audio = await ctx.decodeAudioData(buffer);
  const samples = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const ch = audio.getChannelData(c);
    for (let i = 0; i < ch.length; i++) samples[i] += ch[i] / audio.numberOfChannels;
  }
  return { samples, sampleRate: audio.sampleRate };
};
