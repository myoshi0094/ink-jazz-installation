import { describe, expect, it } from "vitest";
import type { MusicAnalysis } from "./music";
import { createStrokePlayer, planTimeline } from "./player";
import { createNoise, seededRandom } from "./noise";
import type { InkRenderer } from "./renderer";
import { DEFAULT_SETTINGS } from "./settings";
import { ASPECTS, DrawingSchema, LIMITS, normalizeDrawing, resampleStroke, type Drawing } from "./strokes";

const pathLength = (pts: { x: number; y: number }[]) =>
  pts.reduce((sum, p, i) => (i === 0 ? 0 : sum + Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y)), 0);

describe("軌跡の平滑化", () => {
  it("直線はほぼ等間隔に刻まれ、端点が残る", () => {
    const out = resampleStroke(
      [
        { x: 0, y: 0, p: 0 },
        { x: 100, y: 0, p: 1 },
      ],
      5,
    );
    expect(out[0]).toMatchObject({ x: 0, y: 0 });
    expect(out[out.length - 1]).toMatchObject({ x: 100, y: 0, p: 1 });
    for (let i = 1; i < out.length - 1; i++) {
      expect(Math.hypot(out[i].x - out[i - 1].x, out[i].y - out[i - 1].y)).toBeCloseTo(5, 1);
    }
    // 筆圧は弧長に沿って補間される
    expect(out[10].p).toBeCloseTo(0.5, 1);
  });

  it("曲線は制御点を通り、長さが保たれる", () => {
    const pts = [
      { x: 0, y: 0, p: 0.5 },
      { x: 50, y: 50, p: 0.5 },
      { x: 100, y: 0, p: 0.5 },
    ];
    const out = resampleStroke(pts, 2);
    const nearMid = Math.min(...out.map((p) => Math.hypot(p.x - 50, p.y - 50)));
    expect(nearMid).toBeLessThan(2);
    expect(pathLength(out)).toBeGreaterThan(140);
    expect(pathLength(out)).toBeLessThan(170);
  });

  it("点が 1 つ以下でも落ちない", () => {
    expect(resampleStroke([], 3)).toEqual([]);
    expect(resampleStroke([{ x: 1, y: 2, p: 0.3 }], 3)).toEqual([{ x: 1, y: 2, p: 0.3 }]);
  });
});

const stroke = (points: { x: number; y: number; p: number }[]) => ({
  points,
  speed: "medium" as const,
  ink: "normal" as const,
  ending: "harai" as const,
});

describe("AI の出力の整え方", () => {
  it("紙の外の座標と範囲外の筆圧を収め、点が足りない画を捨てる", () => {
    const d = normalizeDrawing(
      {
        title: "t",
        intent: "i",
        strokes: [
          stroke([
            { x: -50, y: 2000, p: 3 },
            { x: 9999, y: 10, p: -1 },
          ]),
          stroke([{ x: 10, y: 10, p: 0.5 }]),
        ],
      },
      "landscape",
    );
    expect(d.strokes).toHaveLength(1);
    expect(d.strokes[0].points[0]).toEqual({ x: 0, y: ASPECTS.landscape.height, p: 1 });
    expect(d.strokes[0].points[1]).toEqual({ x: ASPECTS.landscape.width, y: 10, p: 0 });
  });

  it("筆数と点数の上限を守る", () => {
    const many = Array.from({ length: 80 }, () =>
      stroke(Array.from({ length: 100 }, (_, i) => ({ x: i, y: i, p: 0.5 }))),
    );
    const d = normalizeDrawing({ title: "t", intent: "i", strokes: many }, "square");
    expect(d.strokes).toHaveLength(LIMITS.strokes);
    expect(d.strokes[0].points).toHaveLength(LIMITS.pointsPerStroke);
  });

  it("スキーマは想定外の形を弾く", () => {
    expect(DrawingSchema.safeParse({ title: "t", intent: "i", strokes: [{ points: [] }] }).success).toBe(false);
  });
});

describe("軌跡の再生", () => {
  const drawing: Drawing = {
    title: "t",
    intent: "i",
    strokes: [
      stroke([
        { x: 100, y: 100, p: 0.9 },
        { x: 400, y: 300, p: 0.6 },
        { x: 700, y: 250, p: 0.3 },
      ]),
      { ...stroke([
        { x: 200, y: 700, p: 0.5 },
        { x: 600, y: 720, p: 0.8 },
      ]), ending: "tome", ink: "dry", speed: "slow" },
    ],
  };

  const fakeRenderer = () => {
    const segments: { x1: number; y1: number; w: number; dryness: number }[] = [];
    const r: InkRenderer = {
      scale: 1,
      drawSegment: (_x0, _y0, x1, y1, _w0, w1, _t, state) => void segments.push({ x1, y1, w: w1, dryness: state.dryness }),
      endStroke: () => {},
      reseed: () => {},
      eraseDot: () => {},
      drawDot: () => {},
      drawBleed: () => {},
      widthFor: (p) => 1 + 33 * p,
      fade: () => {},
      clear: () => {},
    };
    return { r, segments };
  };

  it("時間とともに描き進み、最後は終点まで届く", () => {
    const { r, segments } = fakeRenderer();
    const player = createStrokePlayer({
      drawing,
      renderer: r,
      noise: createNoise(seededRandom(1)),
      settings: () => DEFAULT_SETTINGS,
      unit: 1,
    });
    expect(player.step(0.5)).toBe(false);
    const early = player.progress();
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(1);

    player.finish();
    expect(player.progress()).toBeCloseTo(1, 5);
    expect(player.step(1)).toBe(true);
    const last = segments[segments.length - 1];
    expect(last.x1).toBeCloseTo(600, 0);
    expect(last.y1).toBeCloseTo(720, 0);
  });

  it("乾いた墨の画は、潤った画よりかすれる", () => {
    const { r, segments } = fakeRenderer();
    createStrokePlayer({
      drawing,
      renderer: r,
      noise: createNoise(seededRandom(2)),
      settings: () => DEFAULT_SETTINGS,
      unit: 1,
    }).finish();
    const firstOfSecond = segments.findIndex((s) => s.y1 > 650);
    const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const wet = avg(segments.slice(0, firstOfSecond).map((s) => s.dryness));
    const dry = avg(segments.slice(firstOfSecond).map((s) => s.dryness));
    expect(dry).toBeGreaterThan(wet);
  });
});

describe("曲に合わせた再生", () => {
  const music: MusicAnalysis = {
    duration: 20,
    bpm: 120,
    beatOffset: 0.1,
    beatsPerBar: 4,
    energyStep: 0.5,
    // 前半は静か、後半は強い
    energy: Array.from({ length: 40 }, (_, i) => (i < 20 ? 0.1 : 0.9)),
    sections: [
      { start: 0, end: 10, energy: 0.1, level: "quiet" },
      { start: 10, end: 20, energy: 0.9, level: "loud" },
    ],
  };
  const line = (y: number, at: number) => ({
    points: [
      { x: 100, y, p: 0.6 },
      { x: 700, y, p: 0.6 },
    ],
    speed: "medium" as const,
    ink: "normal" as const,
    ending: "tome" as const,
    at,
  });

  it("描き始めを拍にそろえ、順番を守り、次の筆画の前に描き終える", () => {
    const plan = planTimeline([{ at: 2.27 }, { at: 1.0 }, { at: 12.4 }], [5, 1, 30], music);
    // 2.27 秒は 2.1 秒の拍にそろう。2 本目は 1 本目より前に戻らない
    expect(plan[0].start).toBeCloseTo(2.1, 5);
    expect(plan[1].start).toBeGreaterThanOrEqual(plan[0].start + 0.25 - 1e-9);
    expect(plan[0].end).toBeLessThanOrEqual(plan[1].start);
    // 最後の筆画は曲の終わりまでに収める
    expect(plan[2].end).toBeLessThanOrEqual(music.duration);
  });

  it("決めた時刻に描き始め、曲の強い所ほど筆圧が上がる", () => {
    const segments: { t: number; pressure: number; y: number }[] = [];
    let clock = 0;
    const r: InkRenderer = {
      scale: 1,
      drawSegment: (_x0, _y0, _x1, y1, _w0, _w1, _t, state) => void segments.push({ t: clock, pressure: state.pressure, y: y1 }),
      endStroke: () => {},
      reseed: () => {},
      eraseDot: () => {},
      drawDot: () => {},
      drawBleed: () => {},
      widthFor: (p) => 1 + 33 * p,
      fade: () => {},
      clear: () => {},
    };
    const player = createStrokePlayer({
      drawing: { title: "", intent: "", strokes: [line(200, 2), line(600, 12)] },
      renderer: r,
      noise: createNoise(seededRandom(3)),
      settings: () => DEFAULT_SETTINGS,
      unit: 1,
      music,
    });
    for (let i = 0; i < 60 * 25 && !player.step(1 / 60); i++) clock += 1 / 60;
    const first = segments.filter((s) => s.y === 200);
    const second = segments.filter((s) => s.y === 600);
    expect(first[0].t).toBeGreaterThan(1.9);
    expect(first[first.length - 1].t).toBeLessThan(second[0].t);
    expect(second[0].t).toBeGreaterThan(11.9);
    const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(avg(second.map((s) => s.pressure))).toBeGreaterThan(avg(first.map((s) => s.pressure)));
  });
});

describe("isAspect", () => {
  it("元から持っている名前（constructor など）は紙の形として通さない", async () => {
    const { isAspect } = await import("./aspects");
    expect(isAspect("landscape")).toBe(true);
    expect(isAspect("constructor")).toBe(false);
    expect(isAspect("toString")).toBe(false);
  });
});
