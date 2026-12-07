import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { RUNTIME_OUT, bundleRuntime, generatedModule } from "../../../../scripts/sketch-runtime.mjs";
import { BRUSH_PRESETS, DEFAULT_SETTINGS, applyPreset } from "../settings";
import type { Drawing } from "../strokes";
import type { HandDrawing } from "../handDrawing";
import {
  drawingSketch,
  handDrawingSketch,
  installationSketch,
  safeFileName,
  settingsSource,
  sketchHtml,
} from "./exportSketch";

const DRAWING: Drawing = {
  title: "円相 */ </script>",
  intent: "一筆で\n円を描く",
  strokes: [
    {
      points: [
        { x: 100, y: 100, p: 0.4 },
        { x: 300, y: 200, p: 0.8 },
      ],
      speed: "slow",
      ink: "wet",
      ending: "harai",
    },
  ],
};

describe("書き出す墨の処理", () => {
  it("runtime.generated.ts が最新（筆の処理を変えたら npm run build:sketch-runtime）", async () => {
    const code: string = await bundleRuntime();
    expect(await readFile(RUNTIME_OUT, "utf8")).toBe(generatedModule(code));
  }, 20000);
});

describe("p5.js スケッチの書き出し", () => {
  it("設定をコメント付きで書き、評価すると元の値に戻る", () => {
    const settings = applyPreset({ ...DEFAULT_SETTINGS }, BRUSH_PRESETS[4]);
    const src = settingsSource(settings);
    expect(src).toContain("// 毛の本数");
    expect(new Function(`${src}\nreturn SETTINGS;`)()).toEqual(settings);
  });

  it("展示のスケッチは構文として正しく、setup / draw を持つ", () => {
    const js = installationSketch({ name: "斗筆の展示 */", settings: DEFAULT_SETTINGS });
    const fns = new Function(`${js}\nreturn { setup, draw, keyPressed, SETTINGS };`)() as Record<string, unknown>;
    expect(typeof fns.setup).toBe("function");
    expect(typeof fns.draw).toBe("function");
    expect(fns.SETTINGS).toEqual(DEFAULT_SETTINGS);
  });

  it("軌跡のスケッチは軌跡と紙の大きさをそのまま持つ", () => {
    const js = drawingSketch({ drawing: DRAWING, aspect: "portrait", settings: DEFAULT_SETTINGS, unit: 1.6, seed: 42 });
    const out = new Function(`${js}\nreturn { DRAWING, PAPER, UNIT, SEED, setup };`)() as {
      DRAWING: Drawing;
      PAPER: { width: number; height: number };
      UNIT: number;
      SEED: number;
    };
    expect(out.DRAWING).toEqual(DRAWING);
    expect(out.PAPER).toEqual({ width: 1000, height: 1500 });
    expect(out.UNIT).toBe(1.6);
    expect(out.SEED).toBe(42);
  });

  it("AI の絵の加筆も、使った筆と筆運びごと書き出す", () => {
    const additions: HandDrawing = {
      width: 1600,
      height: 2400,
      brushes: [DEFAULT_SETTINGS],
      strokes: [
        { brush: 0, seed: 5, end: 100, points: [[10, 20, 0, -1, 0.5]] },
        { tool: "eraser", size: 30, softness: 0.5, brush: 0, seed: 0, end: 50, points: [[15, 20, 0, -1, 0]] },
      ],
    };
    const js = drawingSketch({ drawing: DRAWING, aspect: "portrait", settings: DEFAULT_SETTINGS, unit: 1.6, seed: 1, additions });
    const out = new Function(`${js}\nreturn { ADDITIONS, ADDITION_BRUSHES };`)() as {
      ADDITIONS: unknown[];
      ADDITION_BRUSHES: unknown[];
    };
    expect(out.ADDITIONS).toEqual(additions.strokes);
    expect(out.ADDITION_BRUSHES).toEqual(additions.brushes);
    // 加筆が無ければ空のまま
    const plain = drawingSketch({ drawing: DRAWING, aspect: "portrait", settings: DEFAULT_SETTINGS, unit: 1.6, seed: 1 });
    expect(new Function(`${plain}\nreturn ADDITIONS;`)()).toEqual([]);
  });

  it("曲に合わせた絵は、曲の解析と曲のファイル名を持ち、押してから曲と一緒に描く", () => {
    const analysis = {
      duration: 30,
      bpm: 96,
      beatOffset: 0.2,
      beatsPerBar: 4,
      energyStep: 0.5,
      energy: [0.1, 0.9],
      sections: [{ start: 0, end: 30, energy: 0.5, level: "medium" as const }],
    };
    const js = drawingSketch({
      drawing: DRAWING,
      aspect: "landscape",
      settings: DEFAULT_SETTINGS,
      unit: 1.6,
      seed: 1,
      music: { file: "song.mp3", analysis },
    });
    const out = new Function(`${js}\nreturn { MUSIC, MUSIC_FILE, startWithMusic, mousePressed };`)() as Record<string, unknown>;
    expect(out.MUSIC).toEqual(analysis);
    expect(out.MUSIC_FILE).toBe("song.mp3");
    expect(typeof out.startWithMusic).toBe("function");
    // HTML 版は曲を埋め込む
    const html = sketchHtml("曲", js, { musicSrc: "data:audio/mpeg;base64,AAAA" });
    expect(html).toContain('window.INK_MUSIC_SRC = "data:audio/mpeg;base64,AAAA"');
    expect(html.indexOf("INK_MUSIC_SRC =")).toBeLessThan(html.indexOf("const MUSIC_FILE"));
  });

  it("HTML に埋め込んでも script を閉じない", () => {
    const html = sketchHtml(
      "<題>",
      drawingSketch({ drawing: DRAWING, aspect: "square", settings: DEFAULT_SETTINGS, unit: 1, seed: 1 }),
    );
    expect(html.match(/<\/script>/g)).toHaveLength(2); // p5.js の読み込みとスケッチ本体だけ
    expect(html).toContain("<title>&lt;題&gt;</title>");
  });

  it("手描きのスケッチは、使った筆と筆運びをそのまま持つ", () => {
    const hand: HandDrawing = {
      width: 800,
      height: 600,
      brushes: [DEFAULT_SETTINGS, applyPreset({ ...DEFAULT_SETTINGS }, BRUSH_PRESETS[2])],
      strokes: [
        { brush: 0, seed: 5, end: 300, points: [[10, 20, 0, -1, 0.5], [40, 50, 120, -1, 0.5]] },
        { brush: 1, seed: 6, end: 0, points: [[100, 100, 0, 0.7, 0.4]] },
      ],
    };
    const js = handDrawingSketch({ name: "試し */", drawing: hand });
    const out = new Function(`${js}\nreturn { BRUSHES, STROKES, setup, draw };`)() as {
      BRUSHES: unknown[];
      STROKES: unknown[];
    };
    expect(out.BRUSHES).toEqual(hand.brushes);
    expect(out.STROKES).toEqual(hand.strokes);
    expect(js).toContain("createCanvas(800, 600)");
  });

  it("ファイル名に使えない文字を除く", () => {
    expect(safeFileName('a/b:c*?"<>|', "x")).toBe("abc");
    expect(safeFileName("  ", "ink")).toBe("ink");
  });
});
