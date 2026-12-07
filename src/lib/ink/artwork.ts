/**
 * AI の絵と、その上の加筆（手で描き足した筆と消しゴム）をひと続きに描く。
 * AI 画面・展示の詳細・書き出したスケッチが同じこの処理で描くので、どこでも同じ絵になる。
 *
 * 座標はすべて紙の画素（AI の軌跡の座標 × AI_UNIT）。加筆の記録も同じ画素の座標で持つ。
 */

import { createHandPlayer, type HandDrawing, type HandPlayer } from "./handDrawing";
import { clamp01 } from "./math";
import { INK_NOISE_SEED, createNoise, seededRandom } from "./noise";
import { startDrawing, type StrokePlayer } from "./player";
import { createInkRenderer, type InkRenderer } from "./renderer";
import type { BrushSettings } from "./settings";
import { ASPECTS, type Aspect } from "./aspects";
import type { MusicAnalysis } from "./music";
import type { Drawing } from "./strokes";

/** AI の軌跡の座標 1 単位あたりの画素数（横長で 2400×1600px の紙になる） */
export const AI_UNIT = 1.6;

/** AI に描かせた絵。筆と乱数の種まで決まれば、いつ描き直しても同じ絵になる */
export interface AiArt {
  drawing: Drawing;
  aspect: Aspect;
  seed: number;
  /** AI の絵を描いた筆 */
  settings: BrushSettings;
  /** 筆の名前（おまかせなら、選ばれた筆の名前） */
  brushLabel: string;
  /** AI に伝えた題材 */
  prompt: string;
  /** 軌跡を考えた AI のモデル名（例: claude-opus-5-5） */
  model?: string;
  /** 曲に合わせて描いた絵なら、その曲（解析と、保存した曲のファイルの名前） */
  music?: ArtMusic | null;
}

/** 絵に合わせた曲。曲のファイル自体は IndexedDB に作品の id で保存する */
export interface ArtMusic {
  /** 曲のファイル名（書き出しや表示に使う） */
  name: string;
  /** ファイルの種類（audio/mpeg など） */
  type: string;
  analysis: MusicAnalysis;
}

/** 紙の大きさ [px] */
export const artSize = (aspect: Aspect, unit: number = AI_UNIT) => ({
  width: Math.round(ASPECTS[aspect].width * unit),
  height: Math.round(ASPECTS[aspect].height * unit),
});

/**
 * 加筆用の筆の描画。手で描き足す時と、記録を描き直す時で同じ作り方をするので、同じ筆致になる。
 * 筆の毛並みは筆画ごとに種から作り直される（handBrush）
 */
export const createAdditionRenderer = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  settings: () => BrushSettings,
): InkRenderer => {
  const renderer = createInkRenderer({ ctx, noise: createNoise(seededRandom(INK_NOISE_SEED)), settings });
  renderer.scale = Math.min(width, height) / 900;
  return renderer;
};

export interface ArtworkPlayer {
  /** dt 秒だけ描き進める。AI の絵を描き終えたら加筆に進む。すべて描き終えたら true */
  step(dt: number): boolean;
  /** 残りを一気に描き切る */
  finish(): void;
  /** 進み具合 0..1（AI の絵と加筆を合わせて） */
  progress(): number;
}

export const createArtworkPlayer = (options: {
  ctx: CanvasRenderingContext2D;
  paper: HTMLCanvasElement;
  art: Pick<AiArt, "drawing" | "aspect" | "seed" | "settings" | "music">;
  additions: HandDrawing | null;
  unit?: number;
}): ArtworkPlayer => {
  const { ctx, paper, art, additions } = options;
  const { width, height } = artSize(art.aspect, options.unit ?? AI_UNIT);
  const ai: StrokePlayer = startDrawing({
    ctx,
    paper,
    width,
    height,
    drawing: art.drawing,
    unit: options.unit ?? AI_UNIT,
    seed: art.seed,
    settings: () => art.settings,
    music: art.music?.analysis ?? null,
  });
  let addBrush: BrushSettings = art.settings;
  let hand: HandPlayer | null = null;
  const startAdditions = () => {
    if (!additions || hand) return;
    const renderer = createAdditionRenderer(ctx, width, height, () => addBrush);
    hand = createHandPlayer({
      drawing: additions,
      renderer,
      onBrush: (b) => {
        addBrush = b;
      },
    });
  };
  // AI と加筆の重み（進み具合の表示用）
  const share = additions ? 0.7 : 1;

  let aiDone = false;
  return {
    step(dt) {
      if (!aiDone) {
        aiDone = ai.step(dt);
        if (!aiDone) return false;
        startAdditions();
        return !hand;
      }
      return hand ? hand.step(dt) : true;
    },
    finish() {
      ai.finish();
      aiDone = true;
      startAdditions();
      hand?.finish();
    },
    progress() {
      if (!aiDone) return clamp01(ai.progress() * share);
      return hand ? clamp01(share + hand.progress() * (1 - share)) : 1;
    },
  };
};
