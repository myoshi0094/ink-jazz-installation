/**
 * AI が描く「筆の軌跡」の形式と、その下ごしらえ（検証・平滑化）。
 * AI は座標と筆圧の並びを返すだけで、墨のかすれやにじみは筆の描画処理が付ける。
 */

import * as z from "zod";
import { clamp, clamp01 } from "./math";

import { ASPECTS, type Aspect } from "./aspects";

export { ASPECTS, isAspect, type Aspect } from "./aspects";

export const LIMITS = {
  promptChars: 400,
  strokes: 40,
  pointsPerStroke: 48,
} as const;

const PointSchema = z.object({
  x: z.number().describe("横位置。0 = 左端、width = 右端"),
  y: z.number().describe("縦位置。0 = 上端、height = 下端"),
  p: z.number().describe("筆圧 0..1。0.1 = 穂先だけ、1 = 筆の腹まで押す"),
});

const strokeFields = {
  points: z
    .array(PointSchema)
    .describe("筆の通り道。描く順に並べた制御点。点の間は滑らかな曲線で結ばれる"),
  speed: z.enum(["slow", "medium", "fast"]).describe("運筆の速さ。遅いほど太く潤い、速いほど細くかすれる"),
  ink: z.enum(["wet", "normal", "dry"]).describe("筆に含ませる墨の量。wet はにじみ、dry はかすれる"),
  ending: z.enum(["harai", "tome"]).describe("終筆。harai = 抜いて払う、tome = 押さえて止める"),
};

const AT_DESCRIPTION = "この筆を描き始める、曲の中の時刻（秒）。曲の構成と拍に合わせる";

const drawingOf = <S extends z.ZodTypeAny>(stroke: S) =>
  z.object({
    title: z.string().describe("作品の題。日本語で短く"),
    intent: z.string().describe("構図と筆運びの意図。日本語で 1〜2 文"),
    strokes: z.array(stroke).describe("描く順に並べた筆画"),
  });

/** AI の出力形式（曲が無い時）。構造化出力のスキーマとしてそのまま API に渡す */
export const ApiDrawingSchema = drawingOf(z.object(strokeFields));

/** AI の出力形式（曲がある時）。筆画ごとに、曲の中で描き始める時刻を必ず持つ */
export const ApiMusicDrawingSchema = drawingOf(
  z.object({ ...strokeFields, at: z.number().describe(AT_DESCRIPTION) }),
);

/** 保存・読み込みに使う形式。曲に合わせて描いた絵だけが at を持つ */
export const DrawingSchema = drawingOf(
  z.object({ ...strokeFields, at: z.number().optional().describe(AT_DESCRIPTION) }),
);

export type Drawing = z.infer<typeof DrawingSchema>;
export type DrawingStroke = Drawing["strokes"][number];
export type { StrokePoint } from "./resample";
export { resampleStroke } from "./resample";

/** AI の出力を描ける範囲に収める。点が 2 つ未満の画は捨て、数の上限を守る */
export const normalizeDrawing = (drawing: Drawing, aspect: Aspect): Drawing => {
  const { width, height } = ASPECTS[aspect];
  const strokes = drawing.strokes
    .map(({ at, ...s }) => ({
      ...s,
      points: s.points
        .filter((pt) => Number.isFinite(pt.x) && Number.isFinite(pt.y))
        .slice(0, LIMITS.pointsPerStroke)
        .map((pt) => ({
          x: clamp(pt.x, 0, width),
          y: clamp(pt.y, 0, height),
          p: Number.isFinite(pt.p) ? clamp01(pt.p) : 0.5,
        })),
      // 曲の中の時刻は、負や非数なら捨てる
      ...(typeof at === "number" && Number.isFinite(at) ? { at: Math.max(0, at) } : {}),
    }))
    .filter((s) => s.points.length >= 2)
    .slice(0, LIMITS.strokes);
  return { title: drawing.title.slice(0, 80), intent: drawing.intent.slice(0, 400), strokes };
};
