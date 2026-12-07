import { describe, expect, it } from "vitest";
import type { BrushState } from "./dynamics";
import { HAND_LIMITS, createHandPlayer, createHandRecorder, parseHandDrawing, type HandDrawing } from "./handDrawing";
import type { InkRenderer } from "./renderer";
import { BRUSH_PRESETS, DEFAULT_SETTINGS, applyPreset } from "./settings";

const fakeRenderer = () => {
  const calls: string[] = [];
  const segments: { x1: number; y1: number; state: BrushState }[] = [];
  const r: InkRenderer = {
    scale: 1,
    drawSegment: (_x0, _y0, x1, y1, _w0, _w1, _t, state) => {
      calls.push("segment");
      segments.push({ x1, y1, state });
    },
    endStroke: () => void calls.push("end"),
    reseed: (seed) => void calls.push(`seed:${seed}`),
    eraseDot: () => void calls.push("erase"),
    drawDot: () => void calls.push("dot"),
    drawBleed: () => void calls.push("bleed"),
    widthFor: (p) => 1 + 33 * p,
    fade: () => {},
    clear: () => {},
  };
  return { r, calls, segments };
};

const mensou = applyPreset({ ...DEFAULT_SETTINGS }, BRUSH_PRESETS[2]);

describe("手描きの記録", () => {
  it("筆画ごとに点・時刻・筆を記録し、同じ筆は 1 つにまとめる", () => {
    const rec = createHandRecorder();
    rec.size(1200, 800);
    rec.begin(DEFAULT_SETTINGS, 11, 10, 20, 1000, null, 0.5);
    rec.point(30, 40, 1100, null, 0.6);
    rec.end(1250);
    rec.begin(mensou, 12, 100, 100, 3000, 0.8, 0.4);
    rec.end(3010);
    rec.begin({ ...DEFAULT_SETTINGS }, 13, 5, 5, 4000, null, 0.5);
    rec.end(4020);
    const d = rec.get()!;
    expect(d.width).toBe(1200);
    expect(d.brushes).toHaveLength(2);
    expect(d.strokes.map((s) => s.brush)).toEqual([0, 1, 0]);
    expect(d.strokes[0]).toEqual({
      brush: 0,
      seed: 11,
      end: 250,
      points: [
        [10, 20, 0, -1, 0.5],
        [30, 40, 100, -1, 0.6],
      ],
    });
    expect(d.strokes[1].points[0][3]).toBe(0.8);
  });

  it("一筆戻すと記録からも消え、使われなくなった筆は除かれる", () => {
    const rec = createHandRecorder();
    rec.begin(DEFAULT_SETTINGS, 1, 0, 0, 0, null, 0.5);
    rec.end(10);
    rec.begin(mensou, 2, 0, 0, 100, null, 0.5);
    rec.end(110);
    rec.pop();
    const d = rec.get()!;
    expect(d.strokes).toHaveLength(1);
    expect(d.brushes).toEqual([DEFAULT_SETTINGS]);
    rec.pop();
    expect(rec.get()).toBeNull();
  });

  it("消すと空になり、保存した記録を読み込めば続きから記録できる", () => {
    const rec = createHandRecorder();
    rec.begin(DEFAULT_SETTINGS, 1, 0, 0, 0, null, 0.5);
    rec.end(10);
    const saved = rec.get()!;
    rec.clear();
    expect(rec.get()).toBeNull();
    rec.load(saved);
    rec.begin(mensou, 2, 5, 5, 500, null, 0.5);
    rec.end(520);
    expect(rec.get()!.strokes).toHaveLength(2);
  });
});

describe("消しゴムの記録", () => {
  it("消しゴムは大きさとぼかしを持つ筆画として残り、筆の一覧には入らない", () => {
    const rec = createHandRecorder();
    rec.begin(mensou, 1, 0, 0, 0, null, 0.5);
    rec.end(10);
    rec.beginErase({ size: 30, softness: 0.333 }, 5, 5, 100);
    rec.point(20, 5, 160, null, 0);
    rec.end(200);
    const d = rec.get()!;
    expect(d.brushes).toEqual([mensou]);
    expect(d.strokes[1]).toEqual({
      tool: "eraser",
      size: 30,
      softness: 0.33,
      brush: 0,
      seed: 0,
      end: 100,
      points: [
        [5, 5, 0, -1, 0],
        [20, 5, 60, -1, 0],
      ],
    });
    // 読み込み直しても同じ
    expect(parseHandDrawing(JSON.parse(JSON.stringify(d)))).toEqual(d);
  });

  it("消しゴムしか使っていなければ、描き直す絵は無い", () => {
    const rec = createHandRecorder();
    rec.beginErase({ size: 30, softness: 0 }, 5, 5, 0);
    rec.end(10);
    expect(rec.get()).toBeNull();
    expect(parseHandDrawing({ brushes: [], strokes: [{ tool: "eraser", points: [[1, 1, 0]] }] })).toBeNull();
  });

  it("再生では、描いた順に筆と消しゴムを使う", () => {
    const { r, calls } = fakeRenderer();
    createHandPlayer({
      drawing: {
        width: 400,
        height: 300,
        brushes: [DEFAULT_SETTINGS],
        strokes: [
          { brush: 0, seed: 9, end: 100, points: [[10, 10, 0, -1, 0.5], [60, 10, 100, -1, 0.5]] },
          { tool: "eraser", size: 20, softness: 0.5, brush: 0, seed: 0, end: 50, points: [[30, 10, 0, -1, 0], [40, 10, 50, -1, 0]] },
        ],
      },
      renderer: r,
      onBrush: () => {},
    }).finish();
    const firstErase = calls.indexOf("erase");
    expect(firstErase).toBeGreaterThan(calls.lastIndexOf("segment"));
  });
});

describe("手描きの記録の読み込み", () => {
  it("壊れた点や範囲外の値を整え、描ける筆画が無ければ null", () => {
    expect(parseHandDrawing(null)).toBeNull();
    expect(parseHandDrawing({ brushes: [], strokes: [] })).toBeNull();
    const d = parseHandDrawing({
      width: 640,
      height: 480,
      brushes: [{ bristleCount: 9999 }],
      strokes: [
        { brush: 7, seed: -1, end: 5, points: [[1, 2, 50, 2, 9], ["x", 0, 0], [3, 4, 10]] },
        { brush: 0, points: [] },
      ],
    }) as HandDrawing;
    expect(d.brushes[0].bristleCount).toBe(128);
    expect(d.strokes).toHaveLength(1);
    expect(d.strokes[0].brush).toBe(0);
    // 時刻は戻らず、筆圧と音は 0..1 に収まる
    expect(d.strokes[0].points).toEqual([
      [1, 2, 50, 1, 1],
      [3, 4, 50, -1, 0.5],
    ]);
    expect(d.strokes[0].end).toBe(50);
  });

  it("点の数の上限を守る", () => {
    const many = Array.from({ length: HAND_LIMITS.points }, (_, i) => [i % 500, 10, i, -1, 0.5]);
    const d = parseHandDrawing({
      brushes: [DEFAULT_SETTINGS],
      strokes: [{ points: many }, { points: [[1, 1, 0]] }],
    })!;
    expect(d.strokes).toHaveLength(1);
  });
});

describe("手描きの再生", () => {
  const drawing: HandDrawing = {
    width: 800,
    height: 600,
    brushes: [DEFAULT_SETTINGS, mensou],
    strokes: [
      {
        brush: 0,
        seed: 3,
        end: 400,
        points: Array.from({ length: 20 }, (_, i) => [100 + i * 10, 200, i * 20, -1, 0.5] as [number, number, number, number, number]),
      },
      { brush: 1, seed: 4, end: 30, points: [[300, 300, 0, -1, 0.5]] },
    ],
  };

  it("記録した間合いで描き進み、最後まで描き切る。筆も記録どおりに替わる", () => {
    const { r, calls, segments } = fakeRenderer();
    const used: string[] = [];
    const player = createHandPlayer({ drawing, renderer: r, onBrush: (b) => used.push(b.bristleCount.toString()) });
    expect(player.step(0.5)).toBe(false);
    const early = segments.length;
    expect(early).toBeGreaterThan(0);
    expect(player.progress()).toBeGreaterThan(0);
    player.finish();
    expect(player.progress()).toBe(1);
    expect(segments.length).toBeGreaterThan(early);
    // 速く動かしたまま離したので、手描きと同じく終点の先へ払いが伸びる
    const last = segments[segments.length - 1];
    expect(last.x1).toBeGreaterThan(290);
    expect(last.y1).toBeCloseTo(200, 5);
    // 筆画ごとに乱数の種を決め直し、2 本目はタップなので点になる
    expect(calls.filter((c) => c.startsWith("seed:"))).toEqual(["seed:3", "seed:4"]);
    expect(calls).toContain("dot");
    expect(used).toEqual([String(DEFAULT_SETTINGS.bristleCount), String(mensou.bristleCount)]);
  });

  it("一筆だけを描き直しても、全体を描き直した時のその一筆と同じになる", () => {
    const record = (d: HandDrawing) => {
      const { r, calls, segments } = fakeRenderer();
      createHandPlayer({ drawing: d, renderer: r, onBrush: () => {} }).finish();
      return { calls, segments: segments.map((s) => [s.x1, s.y1, s.state.pressure, s.state.bleed]) };
    };
    const longFirst: HandDrawing = {
      ...drawing,
      strokes: [{ ...drawing.strokes[0], end: 517 }, { ...drawing.strokes[0], seed: 8, end: 333 }],
    };
    const full = record(longFirst);
    const alone = record({ ...longFirst, strokes: [longFirst.strokes[1]] });
    expect(full.segments.slice(full.segments.length - alone.segments.length)).toEqual(alone.segments);
  });

  it("何度再生しても同じ筆運びになる", () => {
    const run = (dts: number[]) => {
      const { r, segments } = fakeRenderer();
      const player = createHandPlayer({ drawing, renderer: r, onBrush: () => {} });
      for (const dt of dts) player.step(dt);
      player.finish();
      return segments.map((s) => [s.x1, s.y1, s.state.pressure]);
    };
    // 画面の更新間隔が違っても、刻みを固定しているので同じになる
    expect(run([0.016, 0.033, 0.1])).toEqual(run([0.05, 0.05, 0.05, 0.05]));
  });
});

describe("記録の上限と消しゴムの大きさ", () => {
  it("上限に達すると canBegin が false になる", () => {
    const rec = createHandRecorder();
    rec.size(100, 100);
    expect(rec.canBegin()).toBe(true);
    for (let i = 0; i < HAND_LIMITS.strokes; i++) {
      rec.begin(DEFAULT_SETTINGS, i, 1, 1, 0, null, 0.5);
      rec.end(1);
    }
    expect(rec.canBegin()).toBe(false);
  });

  it("紙の画素で記録した大きな消しゴムは、画面の上限で切り詰めない", () => {
    const rec = createHandRecorder();
    rec.size(2400, 1600);
    rec.begin(DEFAULT_SETTINGS, 1, 10, 10, 0, null, 0.5);
    rec.end(10);
    rec.beginErase({ size: 360, softness: 0.5 }, 50, 50, 20);
    rec.end(30);
    const parsed = parseHandDrawing(JSON.parse(JSON.stringify(rec.get())));
    expect(parsed?.strokes[1].size).toBe(360);
  });
});
