import { describe, expect, it } from "vitest";
import { seededRandom } from "./noise";
import {
  analyzeSamples,
  beatSeconds,
  describeMusic,
  loudnessAt,
  parseMusicAnalysis,
  snapToBeat,
  withBpm,
} from "./music";

/** bpm の拍で短い打音を鳴らす合成音。split 秒を境に音量を quiet → loud に変える */
const synth = (opts: { bpm: number; seconds: number; offset?: number; split?: number; quiet?: number; loud?: number }) => {
  const rate = 22050;
  const out = new Float32Array(Math.round(opts.seconds * rate));
  const rand = seededRandom(1);
  const beat = 60 / opts.bpm;
  for (let t = opts.offset ?? 0; t < opts.seconds; t += beat) {
    const amp = t < (opts.split ?? Infinity) ? (opts.quiet ?? 0.6) : (opts.loud ?? 0.6);
    const start = Math.round(t * rate);
    for (let i = 0; i < 1500 && start + i < out.length; i++) {
      out[start + i] += amp * (rand() * 2 - 1) * Math.exp(-i / 300);
    }
  }
  // 弱い持続音（拍の無い所も無音にしない）
  for (let i = 0; i < out.length; i++) out[i] += 0.01 * Math.sin((2 * Math.PI * 220 * i) / rate);
  return { samples: out, rate };
};

describe("曲の解析", () => {
  it("拍の周期からテンポと拍の位置を求める", () => {
    const { samples, rate } = synth({ bpm: 120, seconds: 30, offset: 0.25 });
    const a = analyzeSamples(samples, rate);
    expect(a.duration).toBeCloseTo(30, 1);
    expect(a.bpm).toBeGreaterThan(117);
    expect(a.bpm).toBeLessThan(123);
    // 最初の拍は 0.25 秒（1 拍 0.5 秒の中で）
    expect(Math.abs(a.beatOffset - 0.25)).toBeLessThan(0.06);
  });

  it("ゆっくりした曲のテンポも取れる", () => {
    const { samples, rate } = synth({ bpm: 84, seconds: 30 });
    const a = analyzeSamples(samples, rate);
    expect(Math.abs(a.bpm - 84)).toBeLessThan(3);
  });

  it("強弱が大きく変わる所で曲を区切り、小節の頭にそろえる", () => {
    const { samples, rate } = synth({ bpm: 120, seconds: 48, split: 24, quiet: 0.05, loud: 0.9 });
    const a = analyzeSamples(samples, rate);
    expect(a.sections.length).toBe(2);
    expect(a.sections[0].level).not.toBe("loud");
    expect(a.sections[1].level).toBe("loud");
    // 1 小節は 2 秒。区切りは 24 秒付近の小節の頭
    const cut = a.sections[1].start;
    expect(Math.abs(cut - 24)).toBeLessThanOrEqual(2);
    const bars = (cut - a.beatOffset) / 2;
    expect(Math.abs(bars - Math.round(bars))).toBeLessThan(0.01);
    expect(loudnessAt(a, 40)).toBeGreaterThan(loudnessAt(a, 10));
  });

  it("テンポを直すと、拍と区切りがそれにそろう", () => {
    const { samples, rate } = synth({ bpm: 120, seconds: 30 });
    const a = withBpm(analyzeSamples(samples, rate), 60);
    expect(a.bpm).toBe(60);
    expect(beatSeconds(a)).toBe(1);
    expect(snapToBeat(a, 3.4)).toBeCloseTo(a.beatOffset + 3, 5);
  });

  it("保存データを整え、壊れていれば null", () => {
    expect(parseMusicAnalysis(null)).toBeNull();
    expect(parseMusicAnalysis({ duration: -1, bpm: 100 })).toBeNull();
    const a = parseMusicAnalysis({ duration: 10, bpm: 999, energy: [2, -1, 0.5], sections: [] })!;
    expect(a.bpm).toBe(240);
    expect(a.energy).toEqual([1, 0, 0.5]);
    expect(a.sections).toHaveLength(1);
  });

  it("AI に伝える文章に、テンポと構成と強弱が入る", () => {
    const { samples, rate } = synth({ bpm: 120, seconds: 48, split: 24, quiet: 0.05, loud: 0.9 });
    const text = describeMusic(analyzeSamples(samples, rate));
    expect(text).toContain("BPM");
    expect(text).toContain("区切り 2");
    expect(text).toContain("強弱の移り変わり");
  });
});
