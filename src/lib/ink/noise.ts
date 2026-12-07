/**
 * p5.js の noise() と同じアルゴリズム（Perlin 系の値ノイズ＋オクターブ合成）を、
 * p5 に依存せず使えるように移植したもの。インスタレーション・エディタ・AI 描画で同じ筆致になる。
 */

const YWRAPB = 4;
const YWRAP = 1 << YWRAPB;
const ZWRAPB = 8;
const ZWRAP = 1 << ZWRAPB;
const SIZE = 4095;

const scaledCosine = (i: number): number => 0.5 * (1 - Math.cos(i * Math.PI));

export type Noise = (x: number, y?: number, z?: number) => number;

export const createNoise = (rand: () => number = Math.random, octaves = 4, falloff = 0.5): Noise => {
  const table = Array.from({ length: SIZE + 1 }, () => rand());

  return (x, y = 0, z = 0) => {
    x = Math.abs(x);
    y = Math.abs(y);
    z = Math.abs(z);
    let xi = Math.floor(x);
    let yi = Math.floor(y);
    let zi = Math.floor(z);
    let xf = x - xi;
    let yf = y - yi;
    let zf = z - zi;
    let r = 0;
    let ampl = 0.5;

    for (let o = 0; o < octaves; o++) {
      let of = xi + (yi << YWRAPB) + (zi << ZWRAPB);
      const rxf = scaledCosine(xf);
      const ryf = scaledCosine(yf);

      let n1 = table[of & SIZE];
      n1 += rxf * (table[(of + 1) & SIZE] - n1);
      let n2 = table[(of + YWRAP) & SIZE];
      n2 += rxf * (table[(of + YWRAP + 1) & SIZE] - n2);
      n1 += ryf * (n2 - n1);

      of += ZWRAP;
      n2 = table[of & SIZE];
      n2 += rxf * (table[(of + 1) & SIZE] - n2);
      let n3 = table[(of + YWRAP) & SIZE];
      n3 += rxf * (table[(of + YWRAP + 1) & SIZE] - n3);
      n2 += ryf * (n3 - n2);

      n1 += scaledCosine(zf) * (n2 - n1);
      r += n1 * ampl;
      ampl *= falloff;

      xi <<= 1;
      xf *= 2;
      yi <<= 1;
      yf *= 2;
      zi <<= 1;
      zf *= 2;
      if (xf >= 1) {
        xi++;
        xf--;
      }
      if (yf >= 1) {
        yi++;
        yf--;
      }
      if (zf >= 1) {
        zi++;
        zf--;
      }
    }
    return r;
  };
};

/**
 * 毛筆のかすれや縁の揺らぎに使うノイズの種。どの画面でも同じ表を使うので、
 * 記録した手描きを別の画面（書き出したスケッチ）で描き直しても同じかすれ方になる
 */
export const INK_NOISE_SEED = 7;

/** 再現可能な乱数（Mulberry32） */
export const seededRandom = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
