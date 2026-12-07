import { describe, expect, it } from "vitest";
import { DEFAULT_ERASER, createEraser, sanitizeEraser } from "./eraser";
import type { InkRenderer } from "./renderer";

const fake = () => {
  const dots: { x: number; y: number; r: number; soft: number; a: number }[] = [];
  const r = {
    scale: 1,
    eraseDot: (x: number, y: number, radius: number, softness: number, alpha: number) =>
      void dots.push({ x, y, r: radius, soft: softness, a: alpha }),
  } as unknown as InkRenderer;
  return { r, dots };
};

describe("消しゴム", () => {
  it("大きさとぼかしを範囲内に収める", () => {
    expect(sanitizeEraser({ size: 9999, softness: -1 })).toEqual({ size: 200, softness: 0 });
    expect(sanitizeEraser(null)).toEqual(DEFAULT_ERASER);
  });

  it("道筋に沿って等間隔に跡を置き、区間をまたいでも間隔が揃う", () => {
    const { r, dots } = fake();
    const e = createEraser(r);
    e.down(0, 0, { size: 50, softness: 0.5 });
    e.move(7, 0);
    e.move(31, 0);
    e.move(100, 0);
    e.up();
    const xs = dots.map((d) => d.x);
    const gaps = xs.slice(1).map((x, i) => x - xs[i]);
    for (const g of gaps) expect(g).toBeCloseTo(6, 5);
    expect(dots[0].r).toBe(25);
  });

  it("くっきりなら 1 回で消し切り、ぼかすほど 1 回は薄く重ねて消す", () => {
    const hard = fake();
    createEraser(hard.r).down(0, 0, { size: 40, softness: 0 });
    expect(hard.dots[0].a).toBe(1);
    const soft = fake();
    createEraser(soft.r).down(0, 0, { size: 40, softness: 1 });
    expect(soft.dots[0].a).toBeLessThan(0.5);
  });

  it("タップでは、その場を重ねて丸く消し切る", () => {
    const { r, dots } = fake();
    const e = createEraser(r);
    e.down(10, 10, { size: 40, softness: 0.8 });
    e.up();
    expect(dots.length).toBeGreaterThan(5);
    const a = dots[0].a;
    expect(1 - Math.pow(1 - a, dots.length)).toBeGreaterThan(0.98);
  });
});
