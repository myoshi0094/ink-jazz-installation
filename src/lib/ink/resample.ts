/**
 * 軌跡の点列を滑らかな曲線にして、等間隔に取り直す。
 * 書き出した p5.js スケッチにも入るので、zod などには依存させない。
 */

import { lerp } from "./math";

export interface StrokePoint {
  x: number;
  y: number;
  /** 筆圧 0..1 */
  p: number;
}

/** Catmull-Rom 曲線上の 1 点 */
const catmullRom = (p0: number, p1: number, p2: number, p3: number, t: number): number => {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
};

/**
 * 制御点を滑らかな曲線で結び、ほぼ等間隔（spacing）の点列にする。
 * 筆圧 p は弧長に沿って線形補間する。最初と最後の点は必ず残る。
 */
export const resampleStroke = (points: StrokePoint[], spacing: number): StrokePoint[] => {
  if (points.length === 0) return [];
  if (points.length === 1) return [{ ...points[0] }];
  const step = Math.max(0.25, spacing);

  // 1. 曲線を細かく刻む
  const dense: StrokePoint[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[Math.max(0, i - 1)];
    const b = points[i];
    const c = points[i + 1];
    const d = points[Math.min(points.length - 1, i + 2)];
    const n = Math.max(2, Math.ceil(Math.hypot(c.x - b.x, c.y - b.y) / (step * 0.5)));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      dense.push({
        x: catmullRom(a.x, b.x, c.x, d.x, t),
        y: catmullRom(a.y, b.y, c.y, d.y, t),
        p: lerp(b.p, c.p, t),
      });
    }
  }
  dense.push({ ...points[points.length - 1] });

  // 2. 弧長に沿って等間隔に取り直す
  const out: StrokePoint[] = [{ ...dense[0] }];
  let carried = 0;
  for (let i = 1; i < dense.length; i++) {
    const prev = dense[i - 1];
    const cur = dense[i];
    const seg = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    if (seg === 0) continue;
    let pos = step - carried;
    while (pos <= seg) {
      const t = pos / seg;
      out.push({ x: lerp(prev.x, cur.x, t), y: lerp(prev.y, cur.y, t), p: lerp(prev.p, cur.p, t) });
      pos += step;
    }
    carried = seg - (pos - step);
  }
  const last = dense[dense.length - 1];
  const tail = out[out.length - 1];
  if (Math.hypot(last.x - tail.x, last.y - tail.y) > step * 0.05) out.push({ ...last });
  return out;
};
