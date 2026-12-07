/**
 * p5.js に書き出したスケッチの中で動く墨の処理。
 * アプリと同じ筆の処理（renderer / autoBrush / player）を 1 つにまとめ、window.InkJazz として公開する。
 *
 * この部品は scripts/build-sketch-runtime.mjs が束ねて runtime.generated.ts に文字列として焼き込む。
 * 筆の処理を変えたら `npm run build:sketch-runtime` で作り直す（テストが古さを検出する）。
 */

import { createAutoBrush, createCoverageMonitor } from "../autoBrush";
import { addMotion, createPresence, stepPresence, stillnessOf } from "../dynamics";
import { follow } from "../math";
import { artSize, createArtworkPlayer } from "../artwork";
import { createHandPlayer, parseHandDrawing } from "../handDrawing";
import { parseMusicAnalysis } from "../music";
import { INK_NOISE_SEED, createNoise, seededRandom } from "../noise";
import { createInkRenderer, paintPaper } from "../renderer";
import { sanitizeSettings, type BrushSettings } from "../settings";
import { ASPECTS, type Aspect } from "../aspects";
import type { Drawing } from "../strokes";

interface Layers {
  /** 墨の層（白地）。この上に和紙を乗算で重ねると完成の見た目になる */
  inkCanvas: HTMLCanvasElement;
  /** 和紙の層 */
  paperCanvas: HTMLCanvasElement;
}

const createLayers = (width: number, height: number, density: number) => {
  const inkCanvas = document.createElement("canvas");
  const paperCanvas = document.createElement("canvas");
  const ctx = inkCanvas.getContext("2d");
  if (!ctx) throw new Error("Canvas2D is unavailable");
  const size = (w: number, h: number) => {
    inkCanvas.width = Math.max(1, Math.round(w * density));
    inkCanvas.height = Math.max(1, Math.round(h * density));
    // 筆の処理は CSS px で座標を扱う
    ctx.setTransform(density, 0, 0, density, 0, 0);
  };
  size(width, height);
  return { inkCanvas, paperCanvas, ctx, size };
};

/** 筆が即興で描き続ける展示 */
const installation = (options: { settings: unknown; width: number; height: number; density?: number }) => {
  const settings = sanitizeSettings(options.settings);
  const density = options.density ?? 1;
  let width = options.width;
  let height = options.height;
  const layers = createLayers(width, height, density);
  const noise = createNoise();
  const renderer = createInkRenderer({ ctx: layers.ctx, noise, settings: () => settings });
  renderer.scale = Math.min(width, height) / 900;
  renderer.clear();
  paintPaper(layers.paperCanvas, width, height, settings.paperColor);
  const auto = createAutoBrush({ renderer, noise, settings: () => settings, size: () => ({ width, height }) });
  const coverage = createCoverageMonitor(layers.inkCanvas);
  auto.pause(1.2);

  let presence = createPresence();
  let clock = 0;
  let audioLevel = 0.3;

  return {
    inkCanvas: layers.inkCanvas,
    paperCanvas: layers.paperCanvas,
    settings,

    /** dtMs ミリ秒ぶん描き進める（p5 の deltaTime をそのまま渡す） */
    update(dtMs: number) {
      const ms = Math.min(50, Math.max(0, dtMs));
      const dt = ms / 1000;
      clock += dt;
      presence = stepPresence(presence, dt, settings);
      const stillness = stillnessOf(presence);
      // 音の代わりに、ノイズで筆の勢いを「呼吸」させる
      audioLevel += (0.3 + 0.35 * noise(clock * 0.8, 77) - audioLevel) * follow(dt, 0.12);
      renderer.fade(ms);
      const regulation = coverage.sample(ms, settings.coverageTarget);
      if (regulation) auto.setRegulation(regulation);
      auto.step(dt, { clock, stillness, audioLevel });
    },

    /** 人の気配。ポインタが動いた量 [px] を渡すと、筆が乱れて躊躇する */
    move(dx: number, dy: number) {
      const diag = Math.hypot(width, height) || 1;
      presence = addMotion(presence, Math.hypot(dx, dy) / diag);
    },

    /** 画面の大きさが変わった時に呼ぶ。描いた墨は残す */
    resize(w: number, h: number) {
      const keep = document.createElement("canvas");
      keep.width = layers.inkCanvas.width;
      keep.height = layers.inkCanvas.height;
      keep.getContext("2d")?.drawImage(layers.inkCanvas, 0, 0);
      width = w;
      height = h;
      layers.size(w, h);
      renderer.clear();
      layers.ctx.save();
      layers.ctx.setTransform(1, 0, 0, 1, 0, 0);
      layers.ctx.drawImage(keep, 0, 0);
      layers.ctx.restore();
      renderer.scale = Math.min(w, h) / 900;
      paintPaper(layers.paperCanvas, w, h, settings.paperColor);
      auto.fit(w, h);
    },

    /** 和紙を真っさらに戻す */
    clear() {
      renderer.clear();
      auto.reset(0.6);
    },
  } satisfies Layers & Record<string, unknown>;
};

/**
 * AI が考えた軌跡を、筆で一筆ずつなぞって描く。描き終えると、手で描き足した加筆を描き直す。
 * 紙の形は軌跡の座標の基準（PAPER）と unit から決まる。seed が同じなら、アプリで描いた絵と同じになる
 */
const drawing = (options: {
  drawing: Drawing;
  settings: unknown;
  unit: number;
  seed: number;
  /** 紙の大きさ（軌跡の座標の基準） */
  paper?: { width: number; height: number };
  additions?: unknown;
  /** 曲に合わせて描く時の曲の解析 */
  music?: unknown;
}) => {
  const settings = sanitizeSettings(options.settings);
  const aspect = aspectOf(options.paper);
  const analysis = options.music ? parseMusicAnalysis(options.music) : null;
  const additions = options.additions ? parseHandDrawing(options.additions) : null;
  const { width, height } = artSize(aspect, options.unit);
  const layers = createLayers(width, height, 1);
  const start = () =>
    createArtworkPlayer({
      ctx: layers.ctx,
      paper: layers.paperCanvas,
      art: {
        drawing: options.drawing,
        aspect,
        seed: options.seed,
        settings,
        music: analysis ? { name: "", type: "", analysis } : null,
      },
      additions,
      unit: options.unit,
    });
  let player = start();
  /** 描き始めてからの時刻 [s]（曲に合わせる時は曲の再生位置） */
  let elapsed = 0;
  let done = false;
  const step = (dt: number) => {
    elapsed += dt;
    done = player.step(dt) || done;
    return done;
  };

  return {
    inkCanvas: layers.inkCanvas,
    paperCanvas: layers.paperCanvas,
    settings,
    /** dtMs ミリ秒ぶん描き進める。描き終えたら true */
    update: (dtMs: number) => step(Math.max(0, dtMs) / 1000),
    /** 曲の再生位置 seconds まで描き進める（曲と筆をずらさない）。描き終えたら true */
    syncTo: (seconds: number) => (seconds > elapsed ? step(seconds - elapsed) : done),
    /** 残りを一気に描き切る */
    finish() {
      player.finish();
      done = true;
    },
    /** 進み具合 0..1 */
    progress: () => player.progress(),
    /** 白紙に戻して最初から描き直す */
    restart() {
      player = start();
      elapsed = 0;
      done = false;
    },
  } satisfies Layers & Record<string, unknown>;
};

/** 手で描いた筆運びの記録を、同じ間合いで一筆ずつ描き直す */
const handDrawing = (options: { drawing: unknown; density?: number }) => {
  const record = parseHandDrawing(options.drawing);
  if (!record) throw new Error("描ける筆運びがありません");
  const density = options.density ?? 1;
  const { width, height } = record;
  const layers = createLayers(width, height, density);
  let brush: BrushSettings = record.brushes[0];
  const renderer = createInkRenderer({
    ctx: layers.ctx,
    noise: createNoise(seededRandom(INK_NOISE_SEED)),
    settings: () => brush,
  });
  renderer.scale = Math.min(width, height) / 900;
  paintPaper(layers.paperCanvas, width, height, record.brushes[0].paperColor);

  const start = () => {
    renderer.clear();
    return createHandPlayer({
      drawing: record,
      renderer,
      onBrush: (b) => {
        brush = b;
      },
    });
  };
  let player = start();

  return {
    inkCanvas: layers.inkCanvas,
    paperCanvas: layers.paperCanvas,
    width,
    height,
    update: (dtMs: number) => player.step(Math.max(0, dtMs) / 1000),
    finish: () => player.finish(),
    progress: () => player.progress(),
    restart() {
      player = start();
    },
  } satisfies Layers & Record<string, unknown>;
};

/** 紙の大きさ（軌跡の座標の基準）から、紙の形を求める */
const aspectOf = (paper: { width: number; height: number } | undefined): Aspect => {
  if (!paper || !(paper.width > 0) || !(paper.height > 0)) return "landscape";
  const r = paper.width / paper.height;
  return (Object.keys(ASPECTS) as Aspect[]).reduce((best, a) =>
    Math.abs(ASPECTS[a].width / ASPECTS[a].height - r) < Math.abs(ASPECTS[best].width / ASPECTS[best].height - r)
      ? a
      : best,
  );
};

(globalThis as unknown as { InkJazz: unknown }).InkJazz = { installation, drawing, handDrawing };
