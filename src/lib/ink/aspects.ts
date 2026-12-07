/**
 * AI に描かせる紙の形と、軌跡の座標の基準となる大きさ。
 * 書き出した p5.js スケッチにも入るので、zod などには依存させない。
 */

export const ASPECTS = {
  landscape: { label: "横長", width: 1500, height: 1000 },
  square: { label: "正方形", width: 1000, height: 1000 },
  portrait: { label: "縦長", width: 1000, height: 1500 },
} as const;

export type Aspect = keyof typeof ASPECTS;

export const isAspect = (v: unknown): v is Aspect =>
  // in だと toString や constructor など、元から持っている名前も通ってしまう
  typeof v === "string" && Object.prototype.hasOwnProperty.call(ASPECTS, v);
