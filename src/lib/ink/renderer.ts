/**
 * 毛筆の描画。インスタレーション・エディタのプレビュー・AI 描画が同じこの処理で墨を置く。
 * インク層は純白地に描き、和紙の色は別キャンバスを乗算で重ねて表現する（消失処理のため）。
 */

import { FADE, type BrushState } from "./dynamics";
import { lerp, smoothstep } from "./math";
import { seededRandom, type Noise } from "./noise";
import { hexToRgb, type BrushSettings } from "./settings";

interface Bristle {
  /** 筆の断面上の位置 -1..1 */
  offset: number;
  /** 含む墨の量 */
  capacity: number;
  /** 太さの個体差 */
  width: number;
  seed: number;
}

export const createBristles = (count: number, rand: () => number): Bristle[] =>
  Array.from({ length: count }, (_, i) => ({
    offset: -1 + (2 * (i + 0.5)) / count + (rand() - 0.5) * 0.03,
    capacity: 0.8 + 0.2 * rand(),
    width: 0.55 + 0.9 * rand(),
    seed: rand() * 1000,
  }));

/** 一筆の途中で変わる量。描画のたびに渡す */
export interface StrokeContext {
  /** 筆に残った墨 0..1 */
  ink: number;
  /** 筆の速さ [px/s] */
  speed: number;
  /** 筆がほぼ止まっている累計時間 [s] */
  dwell: number;
}

export interface InkRenderer {
  /** 画面の大きさから求めた太さの基準（900px で 1） */
  scale: number;
  /** 毛の束を (x0,y0)→(x1,y1) に走らせる。travel0 はこの一筆の走行距離 */
  drawSegment(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    w0: number,
    w1: number,
    travel0: number,
    state: BrushState,
    stroke: StrokeContext,
  ): void;
  /**
   * 点（てん）。筆先を置き、heading の向きへ押し込んで止める形。
   * 穂先側が尖り、押し込んだ側が丸く膨らむ涙形を、乾き具合に応じた筋とともに描く
   */
  drawDot(x: number, y: number, size: number, heading: number, state: BrushState, stroke: StrokeContext): void;
  /**
   * 筆画を終える。止めた筆先の丸みを、最後の区間の先に付け足す（付けないと終わりが平らに切れる）。
   * 筆を紙から離す時に、その筆画の走行距離を添えて呼ぶ。別の筆画の継ぎ目には付けない
   */
  endStroke(travel: number): void;
  /**
   * 消しゴムの跡を 1 つ置く。墨の層を白に戻すと、重ねた和紙の地がそのまま見える。
   * softness 0 で縁がくっきり、1 で中心から縁までなだらかに薄くなる。alpha は 1 回で消す強さ
   */
  eraseDot(x: number, y: number, radius: number, softness: number, alpha: number): void;
  /** 乱数を seed から決め直し、毛並みを作り直す。筆画の始めに呼ぶと、同じ seed で同じ筆致になる */
  reseed(seed: number): void;
  /** にじみ。滞留時間に応じて育つ */
  drawBleed(x: number, y: number, width: number, state: BrushState, stroke: StrokeContext): void;
  /** 筆圧から線幅を求める */
  widthFor(pressure: number): number;
  /** 経過時間に応じて線を和紙へ沈める（fadeSpeed 0 なら何もしない） */
  fade(dtMs: number): void;
  /** インク層を純白に戻す */
  clear(): void;
}

export const createInkRenderer = (options: {
  ctx: CanvasRenderingContext2D;
  noise: Noise;
  settings: () => BrushSettings;
  rand?: () => number;
}): InkRenderer => {
  const { ctx, noise, settings } = options;
  let rand = options.rand ?? Math.random;

  let bristles = createBristles(settings().bristleCount, rand);

  /**
   * 継ぎ目を合わせるための、直前の区間の終わりの形。
   * 毎フレーム区間ごとに描くので、終わりの辺や毛の位置を次の区間の始まりにそのまま使い、隙間や重なりの縞を出さない
   */
  interface Edge {
    lx: number;
    ly: number;
    rx: number;
    ry: number;
  }
  /** 毛 1 本の、直前の区間での終わりの位置と描き方 */
  interface BristleEnd {
    x: number;
    y: number;
    style: string;
    lineWidth: number;
  }
  let joint: {
    travelEnd: number;
    /** 直前の区間の進む向き（単位ベクトル） */
    dirX: number;
    dirY: number;
    /** 直前の区間の終わりの線幅 */
    width: number;
    halo: Edge;
    haloStyle: string | null;
    /** にじみの暈の濃さ（次の区間へ滑らかに繋ぐ） */
    haloAlpha: number;
    core: Edge;
    coreStyle: string | null;
    coreAlpha: number;
    /** 紙に触れている毛の範囲（筆圧で変わる）。次の区間で滑らかに変える */
    reach: number;
    /** 止めの丸みを塗る、筆の腹の幅と濃さ */
    body: Edge;
    bodyStyle: string;
    bristles: (BristleEnd | null)[];
  } | null = null;
  /** 起筆の丸みを測り始める走行距離（筆を置いた所、または折り返した所） */
  let openFrom = 0;
  let fadeMulAcc = 0;
  let fadeAddAcc = 0;

  let colorKey = "";
  let rgb = hexToRgb(settings().inkColor);
  /** 薄く染みた墨は、膠と煤の粒が分かれてわずかに青みを帯びる（淡墨の色） */
  let thinRgb = tintThin(rgb);
  const inkRgba = (a: number) => `rgba(${rgb.r},${rgb.g},${rgb.b},${a})`;
  const thinRgba = (a: number) => `rgba(${thinRgb.r},${thinRgb.g},${thinRgb.b},${a})`;
  /**
   * 筆画の墨は、濃さを透明度ではなく「白から墨の色へ混ぜた不透明な色」で表し、暗い方を残す合成（darken）で置く。
   * 区間ごとに分けて描いても、継ぎ目を重ねて塗った所が濃い筋にも薄い筋にもならず（網目が出ない）、
   * 既に描いた濃い墨の上を淡い筆が通っても明るくしない
   */
  const mix = (c: { r: number; g: number; b: number }, a: number) => {
    const t = Math.min(1, Math.max(0, a));
    return `rgb(${Math.round(255 + (c.r - 255) * t)},${Math.round(255 + (c.g - 255) * t)},${Math.round(255 + (c.b - 255) * t)})`;
  };
  const solid = (a: number) => mix(rgb, a);
  const thinSolid = (a: number) => mix(thinRgb, a);

  /** 設定の変化（毛の本数・墨の色）に追従する */
  const sync = () => {
    const s = settings();
    if (bristles.length !== s.bristleCount) {
      bristles = createBristles(s.bristleCount, rand);
      joint = null;
    }
    if (s.inkColor !== colorKey) {
      colorKey = s.inkColor;
      rgb = hexToRgb(s.inkColor);
      thinRgb = tintThin(rgb);
    }
  };

  const fullRect = (fill: string, op: GlobalCompositeOperation) => {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = op;
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.restore();
  };

  /** 直前の区間の終わりに、止めた筆先の丸みを付ける */
  const capJoint = (j: NonNullable<typeof joint>) => {
    const op = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = "darken";
    const ang = Math.atan2(j.dirY, j.dirX);
    const cap = (edge: Edge, style: string | null) => {
      if (!style) return;
      const mx = (edge.lx + edge.rx) / 2;
      const my = (edge.ly + edge.ry) / 2;
      const half = Math.hypot(edge.lx - edge.rx, edge.ly - edge.ry) / 2;
      if (half < 0.3) return;
      ctx.fillStyle = style;
      ctx.beginPath();
      // 右の縁から筆先を回って左の縁まで、前へ膨らむ半楕円
      ctx.ellipse(mx, my, half * 0.8, half, ang, -Math.PI / 2, Math.PI / 2);
      ctx.closePath();
      ctx.fill();
    };
    cap(j.halo, j.haloStyle);
    cap(j.core, j.coreStyle);
    // 止めは筆を押さえるので、穂の腹がわずかに膨らんだ丸い終わりになる
    cap(j.body, j.bodyStyle);
    // 毛は、穂の中央ほど長く前へ伸びて丸い先になる
    const half = j.width / 2;
    const count = j.bristles.length;
    ctx.lineCap = "round";
    j.bristles.forEach((end, i) => {
      if (!end) return;
      const o = -1 + (2 * (i + 0.5)) / count;
      const len = half * 0.8 * Math.sqrt(Math.max(0, 1 - o * o));
      if (len < 0.3) return;
      ctx.strokeStyle = end.style;
      ctx.lineWidth = end.lineWidth;
      ctx.beginPath();
      ctx.moveTo(end.x, end.y);
      // 毛先は少しずつ細く抜けるよう、半ばで一度曲げる
      ctx.quadraticCurveTo(
        end.x + j.dirX * len * 0.6,
        end.y + j.dirY * len * 0.6,
        end.x + j.dirX * len - o * j.dirY * len * 0.15,
        end.y + j.dirY * len + o * j.dirX * len * 0.15,
      );
      ctx.stroke();
    });
    ctx.lineCap = "butt";
    ctx.globalCompositeOperation = op;
  };

  const renderer: InkRenderer = {
    scale: 1,

    eraseDot(x, y, radius, softness, alpha) {
      if (radius <= 0 || alpha <= 0) return;
      ctx.save();
      ctx.globalCompositeOperation = "source-over";
      const inner = radius * (1 - Math.min(1, Math.max(0, softness)));
      if (inner >= radius - 0.01) {
        ctx.fillStyle = `rgba(255,255,255,${alpha})`;
      } else {
        const g = ctx.createRadialGradient(x, y, inner, x, y, radius);
        g.addColorStop(0, `rgba(255,255,255,${alpha})`);
        g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = g;
      }
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    },

    reseed(seed) {
      rand = seededRandom(seed);
      bristles = createBristles(settings().bristleCount, rand);
      joint = null;
    },

    endStroke(travel) {
      if (joint && travel > 0 && Math.abs(joint.travelEnd - travel) < 0.01) capJoint(joint);
      joint = null;
    },

    drawSegment(x0, y0, x1, y1, w0, w1, travel0, state, stroke) {
      sync();
      const scale = renderer.scale;
      const count = bristles.length;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dist = Math.hypot(dx, dy);
      // 同じ筆画の続きなら、直前の区間の終わりから描き始める
      const prev = travel0 > 0 && joint && Math.abs(joint.travelEnd - travel0) < 0.01 ? joint : null;
      if (travel0 === 0) openFrom = 0;
      if (dist < 0.05) {
        if (prev) prev.travelEnd = travel0 + dist;
        return;
      }
      const fx = dx / dist;
      const fy = dy / dist;
      const nx = -fy;
      const ny = fx;
      // 折り返すほど急に向きが変わった時は、継ぎ目を繋がず、その場に墨を丸く溜めてから描き直す。
      // 前の辺のまま繋ぐと、左右が入れ替わった四角形がねじれて、平らに切れた縁が出る
      const reversed = !!prev && prev.dirX * fx + prev.dirY * fy < -0.2;
      if (reversed && prev) capJoint(prev);
      const cont = reversed ? null : prev;
      // 起筆の丸みは、筆を置いた所か折り返した所から測る
      if (reversed) openFrom = travel0;
      const steps = Math.max(1, Math.ceil(dist / Math.max(1, 1.5 * scale)));
      const k = state.dryness;
      const reach = 0.25 + 0.85 * state.pressure;
      // 区間の始まりは直前の区間の範囲から変える（区間ごとに外側の毛が出たり消えたりすると、縁が四角く段になる）
      const reach0 = cont ? cont.reach : reach;
      const gapFreq = 0.045 / Math.max(0.4, scale);
      const inkAlpha = Math.pow(Math.max(0, stroke.ink), 0.6);
      const spread = settings().bristleSpread;

      // 暗い方を残す合成なので、毛の端を丸くしても継ぎ目で墨が二重にならない。
      // 丸い端にすると、かすれの切れ目が四角い段にならず、毛先らしく丸く抜ける
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.globalCompositeOperation = "darken";

      /**
       * 起筆の丸み。穂先を置いた所から線幅の半分ほど進む間に、幅が半円を描いて開く（0..1）。
       * 書き出しを平らに切らないので、円を描いて終わりが重なっても、まっすぐな切れ目が残らない
       */
      const opening = (tr: number, w: number) => {
        const p = Math.min(1, (tr - openFrom) / Math.max(0.5, w * 0.5));
        return Math.sqrt(Math.max(0, 1 - (1 - p) * (1 - p)));
      };
      const open0 = opening(travel0, w0);
      const open1 = opening(travel0 + dist, w1);

      /**
       * 始まりの辺（直前の区間の終わり）から終わりの辺までを四角形で塗る。終わりの辺を返す。
       * 濃さは直前の区間の濃さ（alpha0）から滑らかに変える（区間ごとに濃さが段になって四角く見えないように）。
       * overlap だけ後ろへ重ねて塗ると、継ぎ目の細い白い筋が消える（濃い芯だけに使う。薄い暈では重ねた所が濃く見える）
       */
      const band = (
        from: Edge | null,
        half0: number,
        half1: number,
        alpha: number | null,
        paint: (a: number) => string = solid,
        alpha0: number | null = null,
        overlap = 0,
      ): Edge => {
        const a = from ?? { lx: x0 + nx * half0, ly: y0 + ny * half0, rx: x0 - nx * half0, ry: y0 - ny * half0 };
        const b = { lx: x1 + nx * half1, ly: y1 + ny * half1, rx: x1 - nx * half1, ry: y1 - ny * half1 };
        // 線幅より小さく曲がると、内側の縁が後ろへ戻ってしまう。内側はその場を軸に回るように留める
        if (from) {
          if ((b.lx - a.lx) * fx + (b.ly - a.ly) * fy < 0) {
            b.lx = a.lx;
            b.ly = a.ly;
          }
          if ((b.rx - a.rx) * fx + (b.ry - a.ry) * fy < 0) {
            b.rx = a.rx;
            b.ry = a.ry;
          }
        }
        if (alpha !== null) {
          const start = alpha0 ?? alpha;
          if (Math.abs(start - alpha) < 0.002) {
            ctx.fillStyle = paint(alpha);
          } else {
            const g = ctx.createLinearGradient(x0, y0, x1, y1);
            g.addColorStop(0, paint(start));
            g.addColorStop(1, paint(alpha));
            ctx.fillStyle = g;
          }
          const ox = from ? -fx * overlap : 0;
          const oy = from ? -fy * overlap : 0;
          ctx.beginPath();
          ctx.moveTo(a.lx + ox, a.ly + oy);
          ctx.lineTo(b.lx, b.ly);
          ctx.lineTo(b.rx, b.ry);
          ctx.lineTo(a.rx + ox, a.ry + oy);
          ctx.closePath();
          ctx.fill();
        }
        return b;
      };

      // にじみの暈（かさ）: 動いている間は連続した帯として薄く広げる（塊を置くと数珠状になる）
      // 書き出しでは平らな端が四角く見えるので、線幅ほど進むまでは薄くしておく
      const haloAlpha =
        0.045 * state.bleed * inkAlpha * smoothstep(0, Math.max(1, w0), travel0) * (1 - smoothstep(0.3, 0.65, k));
      // 墨が多く筆が遅いほど、和紙に吸われて外へ広がる
      const slowness = 1 - smoothstep(20 * scale, 160 * scale, stroke.speed);
      const haloGrow = (1.02 + state.bleed * (0.35 + 0.75 * slowness * inkAlpha)) / 2;
      // 縁は和紙に染みた形のように、ゆっくりしたうねりと、繊維に引っかかる細かな揺れを重ねる
      const ragged = (tr: number) =>
        0.86 +
        0.22 * noise((tr * 0.03) / Math.max(0.4, scale), 911) +
        0.1 * noise((tr * 0.21) / Math.max(0.4, scale), 917);
      const haloStyle = haloAlpha > 0.004 ? thinSolid(haloAlpha) : null;
      const haloEdge = band(
        cont?.halo ?? null,
        w0 * haloGrow * ragged(travel0) * open0,
        w1 * haloGrow * ragged(travel0 + dist) * open1,
        haloAlpha > 0.004 ? haloAlpha : null,
        thinSolid,
        cont ? cont.haloAlpha : null,
        SEAM_OVERLAP,
      );
      if (haloStyle && cont?.haloStyle) {
        // 墨の輪: 染みた墨は縁で乾いて止まるので、暈の外周がわずかに濃い線になる
        ctx.strokeStyle = thinSolid(haloAlpha * 1.8);
        ctx.lineWidth = Math.max(0.5, 0.9 * scale);
        ctx.beginPath();
        ctx.moveTo(cont.halo.lx, cont.halo.ly);
        ctx.lineTo(haloEdge.lx, haloEdge.ly);
        ctx.moveTo(cont.halo.rx, cont.halo.ry);
        ctx.lineTo(haloEdge.rx, haloEdge.ry);
        ctx.stroke();
        // 毛羽: 和紙の繊維に沿って、暈の縁から細く外へ染み出す
        const fibers = state.bleed * slowness * inkAlpha * (dist / Math.max(1, 6 * scale));
        for (let n = 0; n < 2 && rand() < fibers * 0.5 - n; n++) {
          const side = rand() < 0.5 ? 1 : -1;
          const t = rand();
          const ex = lerp(cont.halo[side > 0 ? "lx" : "rx"], haloEdge[side > 0 ? "lx" : "rx"], t);
          const ey = lerp(cont.halo[side > 0 ? "ly" : "ry"], haloEdge[side > 0 ? "ly" : "ry"], t);
          const len = Math.min(w1 * (0.06 + 0.14 * rand()), 9 * scale) * state.bleed;
          const ang = Math.atan2(ny * side, nx * side) + (rand() - 0.5) * 1.6;
          ctx.strokeStyle = thinSolid(haloAlpha * (1.1 + 0.6 * rand()));
          ctx.lineWidth = Math.max(0.4, 0.6 * scale);
          ctx.beginPath();
          ctx.moveTo(ex, ey);
          ctx.quadraticCurveTo(
            ex + Math.cos(ang) * len * 0.5 + (rand() - 0.5) * len * 0.4,
            ey + Math.sin(ang) * len * 0.5 + (rand() - 0.5) * len * 0.4,
            ex + Math.cos(ang) * len,
            ey + Math.sin(ang) * len,
          );
          ctx.stroke();
        }
      }

      // 起筆: 穂先を紙に置いた瞬間の丸い溜まり（平キャップのままだと入りが四角く切れる）
      if (travel0 === 0 && k < 0.85) {
        // 入り: 穂先を斜めに置いてから向きを変えて引くので、頭がわずかに傾いて膨らむ。
        // 筆の腹と同じ濃さで塗る（薄いと頭だけ灰色に浮く）。置いた点より後ろへはみ出さないよう内側に置く
        const rx = Math.max(0.6, w0 * 0.42 * reach);
        // 縁をぼかす（白は暗い方を残す合成では何も変えないので、縁で自然に消える）
        const hx = x0 + fx * rx * 0.95;
        const hy = y0 + fy * rx * 0.95;
        const head = ctx.createRadialGradient(hx, hy, 0, hx, hy, rx * 1.1);
        head.addColorStop(0, solid(0.9 * (1 - smoothstep(0.35, 0.85, k)) * inkAlpha));
        head.addColorStop(0.6, solid(0.9 * (1 - smoothstep(0.35, 0.85, k)) * inkAlpha));
        head.addColorStop(1, solid(0));
        ctx.fillStyle = head;
        ctx.beginPath();
        ctx.ellipse(
          hx,
          hy,
          rx,
          Math.max(0.6, w0 * 0.46 * reach),
          Math.atan2(dy, dx) + 0.45,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }

      // 潤いのある芯（濡れている時だけ、毛の隙間を墨で満たす）
      // 墨の濃淡: 筆に含んだ墨は均一ではないので、走行距離に沿ってゆっくり濃くなったり淡くなったりする
      const tone = 0.86 + 0.28 * noise(travel0 * 0.004 / Math.max(0.4, scale), 433);
      // かすれた筆では毛の隙間は紙の白のまま（芯の灰色を残さない）
      const coreAlpha = 0.86 * (1 - smoothstep(0.12, 0.5, k)) * inkAlpha * tone;
      const coreHalf = (w: number) => Math.max(0.25, w * 0.42 * reach);
      const coreStyle = coreAlpha > 0.01 ? solid(coreAlpha) : null;
      const coreEdge = band(
        cont?.core ?? null,
        coreHalf(w0) * open0,
        coreHalf(w1) * open1,
        coreAlpha > 0.01 ? coreAlpha : null,
        solid,
        cont ? cont.coreAlpha : null,
        Math.min(1.2, 0.6 * scale),
      );

      const bristleEnds: (BristleEnd | null)[] = new Array(bristles.length).fill(null);
      for (let bi = 0; bi < bristles.length; bi++) {
        const b = bristles[bi];
        // 筆圧が弱いと穂先の毛だけが紙に触れる
        if (Math.abs(b.offset) > Math.max(reach0, reach)) continue;
        // かすれ（飛白）: 乾くほど紙に触れない所が増える。外側の毛ほど先に離れる。
        // 抜けても墨が無くなるわけではないので、触れた所は濃いまま（薄い灰色の線にしない）
        // 隙間の判定に使う値はほぼ 0.35〜0.65 に収まるので、その範囲で乾きに応じて少しずつ抜けを増やす
        const threshold = Math.min(0.53, 0.3 + 0.27 * smoothstep(0.2, 1, k) + 0.06 * Math.abs(b.offset) * k);
        // 不透明な色で置くので、ここでの濃さがそのまま紙の上の濃さになる（重ねて濃くはならない）
        const alpha = Math.min(1, Math.pow(Math.max(0, stroke.ink), 0.25) * b.capacity * 1.05 * tone);
        if (alpha < 0.01) continue;

        const style = solid(alpha);
        // 1px より細いと、濃い毛でも縁のぼかしで灰色に見える。重ねても濃くならないので、細い毛は太めに描く
        const lineWidth = Math.max(Math.max(0.9, 0.6 * scale), ((w0 + w1) / 2 / count) * 2.4 * b.width * (1 - 0.3 * k));
        ctx.strokeStyle = style;
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        let penDown = false;
        let endX = 0;
        let endY = 0;
        const from = cont?.bristles[bi] ?? null;
        for (let j = 0; j <= steps; j++) {
          const f = j / steps;
          const tr = travel0 + dist * f;
          const wj = lerp(w0, w1, f);
          // 起筆の丸みの外側にある毛と、筆圧が弱まって紙から浮いた毛は、描かない
          if (Math.abs(b.offset) > Math.min(opening(tr, wj), lerp(reach0, reach, f))) {
            penDown = false;
            continue;
          }
          // かすれ: 隣り合う毛がまとまって紙から離れるので、白い抜けは何本かの毛にまたがる筋になる。
          // 毛ごとの細かな途切れと、和紙の凹凸（高い所から先に墨が付く）を重ねる
          const gap =
            0.55 * noise(b.offset * 4 + 50, tr * gapFreq * 0.3) +
            0.3 * noise(b.seed * 7.3, tr * gapFreq * 2.2) +
            0.15 * noise(b.seed + 71, tr * 0.35 / Math.max(0.4, scale));
          if (gap <= threshold) {
            penDown = false;
            continue;
          }
          // 毛羽立ち: 乾くほど毛が広がり、ばらける。硬く粗い毛ほど大きく広がる
          const splay = 1 + spread * (0.35 * k + k * 0.7 * (noise(b.seed, tr * 0.01) - 0.5) * 2);
          // 毛のうねりは毛の間隔ほどに抑える（太い筆で大きく波打つと、毛髪の落書きのように見える）
          const wobble = (noise(b.seed + 3, tr * 0.02) - 0.5) * Math.min(wj * 0.06, 5 * scale) * spread;
          // 縁の毛は和紙の目に引っかかって、細かく揺れる
          const grain = (noise(b.seed + 9, tr * 0.18 / Math.max(0.4, scale)) - 0.5) * Math.min(1.4 * scale, wj * 0.06) * Math.abs(b.offset);
          const off = b.offset * (wj / 2) * splay + wobble + grain;
          let px = lerp(x0, x1, f) + nx * off;
          let py = lerp(y0, y1, f) + ny * off;
          // 区間の始まりでは、同じ毛が直前の区間で描き終えた位置から続ける。
          // わずかに後ろへ重ねて描き始め、区間の継ぎ目に細い白い筋（網目）が出ないようにする
          if (j === 0 && from) {
            px = from.x - fx * SEAM_OVERLAP;
            py = from.y - fy * SEAM_OVERLAP;
          }
          // 急な曲がりの内側では、毛は後ろへ戻らずその場に留まる（行ったり来たりの筋を出さない）
          if (penDown && (px - endX) * fx + (py - endY) * fy < 0) {
            px = endX;
            py = endY;
          }
          if (penDown) ctx.lineTo(px, py);
          else ctx.moveTo(px, py);
          penDown = true;
          endX = px;
          endY = py;
        }
        ctx.stroke();
        bristleEnds[bi] = penDown ? { x: endX, y: endY, style, lineWidth } : null;
      }

      ctx.globalCompositeOperation = "source-over";
      ctx.lineCap = "butt";
      joint = {
        travelEnd: travel0 + dist,
        dirX: fx,
        dirY: fy,
        width: w1,
        halo: haloEdge,
        haloStyle,
        haloAlpha,
        core: coreEdge,
        coreStyle,
        coreAlpha,
        reach,
        body: {
          lx: x1 + nx * w1 * 0.5 * reach,
          ly: y1 + ny * w1 * 0.5 * reach,
          rx: x1 - nx * w1 * 0.5 * reach,
          ry: y1 - ny * w1 * 0.5 * reach,
        },
        bodyStyle: solid(lerp(0.92, 0.6, k) * inkAlpha * tone),
        bristles: bristleEnds,
      };
    },

    drawDot(x, y, size, heading, state, stroke) {
      sync();
      const inkAlpha = Math.pow(Math.max(0, stroke.ink), 0.6);
      const k = state.dryness;
      const ux = Math.cos(heading);
      const uy = Math.sin(heading);
      // 涙形の輪郭: 穂先（後ろ）は細く、押し込んだ先（前）は丸い。縁は Perlin Noise で揺らす
      const seed = rand() * 100;
      const outline = (grow: number, rough: number) => {
        ctx.beginPath();
        const verts = 48;
        for (let v = 0; v <= verts; v++) {
          const a = (v / verts) * Math.PI * 2;
          const along = Math.cos(a); // +1 が前（押し込んだ側）
          const across = Math.sin(a);
          const half = size * 0.5 * grow;
          const fat = lerp(0.5, 1, Math.sqrt((along + 1) / 2)); // 後ろほど細いが、三角に尖らせない
          // 大きなうねり＋和紙の繊維に引っかかる細かなギザギザ
          const jitter =
            1 +
            rough * (noise(seed + Math.cos(a) * 1.2, seed + Math.sin(a) * 1.2) - 0.5) +
            rough * 0.5 * (noise(seed + 40 + Math.cos(a) * 6, seed + Math.sin(a) * 6) - 0.5);
          const lx = along * half * 0.95 * jitter;
          const ly = across * half * fat * jitter;
          const px = x + ux * lx - uy * ly;
          const py = y + uy * lx + ux * ly;
          if (v === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      };

      // にじみ: 輪郭の外へ柔らかく広がる
      if (state.bleed > 0.05) {
        const r = size * (0.6 + 0.5 * state.bleed);
        const cx = x + ux * size * 0.1;
        const cy = y + uy * size * 0.1;
        const g = ctx.createRadialGradient(cx, cy, size * 0.25, cx, cy, r);
        g.addColorStop(0, inkRgba(0.1 * state.bleed * inkAlpha));
        g.addColorStop(1, inkRgba(0));
        ctx.fillStyle = g;
        outline(1 + 0.6 * state.bleed, 0.5);
        ctx.fill();
      }
      // 本体: 縁は薄く、押し込んだ芯ほど墨が溜まって濃い。乾くほど全体が薄い
      const body = lerp(0.8, 0.45, k) * inkAlpha;
      ctx.fillStyle = inkRgba(body * 0.55);
      outline(1.04, 0.35);
      ctx.fill();
      ctx.fillStyle = inkRgba(body * 0.7);
      outline(0.92, 0.25);
      ctx.fill();
      const core = ctx.createRadialGradient(
        x + ux * size * 0.15,
        y + uy * size * 0.15,
        0,
        x + ux * size * 0.15,
        y + uy * size * 0.15,
        size * 0.45,
      );
      core.addColorStop(0, inkRgba(body * 0.6));
      core.addColorStop(1, inkRgba(0));
      ctx.fillStyle = core;
      outline(0.85, 0.2);
      ctx.fill();

      // 筋: 毛の通った跡。押し込んだ向きに沿って走り、乾くほどはっきり白く抜ける
      ctx.save();
      outline(1.04, 0.35);
      ctx.clip();
      // インク層は純白地なので、白を重ねれば和紙の色が透けて見える（透明にすると消失処理が壊れる）
      ctx.lineCap = "round";
      const lines = Math.round(5 + 10 * k);
      for (let n = 0; n < lines; n++) {
        const off = (rand() - 0.5) * size * 0.8;
        ctx.strokeStyle = `rgba(255,255,255,${(0.06 + 0.35 * k) * rand()})`;
        ctx.lineWidth = Math.max(0.4, size * 0.025 * (0.5 + rand()));
        ctx.beginPath();
        ctx.moveTo(x - ux * size - uy * off, y - uy * size + ux * off);
        ctx.lineTo(x + ux * size - uy * off, y + uy * size + ux * off);
        ctx.stroke();
      }
      ctx.restore();
    },

    drawBleed(x, y, width, state, stroke) {
      sync();
      const scale = renderer.scale;
      // 塊としてのにじみは、筆が滞留している時だけ
      const slow = 1 - smoothstep(4 * scale, 18 * scale, stroke.speed);
      const b = state.bleed * slow;
      if (b < 0.04 || stroke.ink < 0.02) return;
      const inkAmt = Math.pow(stroke.ink, 0.8);
      // 広がる量は筆の太さに比例させつつ、太筆では上限を設ける（大きな穂でも墨が際限なく広がらない）
      const r0 = Math.max(1.5, width * 0.5);
      const radius = r0 + Math.min(r0, 17 * scale) * (1.6 * b + Math.min(stroke.dwell, 4) * 0.45);
      const blobs = b > 0.6 ? 2 : 1;
      // 書き出しの直後は、にじみが筆を置いた点より後ろへはみ出さないよう、進む向きへずらす
      let sx = 0;
      let sy = 0;
      if (joint) {
        const shift = Math.max(0, radius * 0.9 - (joint.travelEnd - openFrom));
        sx = joint.dirX * shift;
        sy = joint.dirY * shift;
      }
      for (let n = 0; n < blobs; n++) {
        const cx = x + sx + (rand() - 0.5) * width * 0.6;
        const cy = y + sy + (rand() - 0.5) * width * 0.6;
        const a = 0.03 * b * inkAmt;
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
        g.addColorStop(0, thinRgba(a));
        g.addColorStop(0.55, thinRgba(a * 0.45));
        // 墨の輪: 広がった墨は縁で乾いて止まり、外周がわずかに濃くなる
        g.addColorStop(0.86, thinRgba(a * 0.75));
        g.addColorStop(1, thinRgba(0));
        ctx.fillStyle = g;
        ctx.beginPath();
        const verts = 18;
        const blobSeed = rand() * 100;
        for (let v = 0; v <= verts; v++) {
          const ang = (v / verts) * Math.PI * 2;
          const r = radius * (0.78 + 0.44 * noise(blobSeed + Math.cos(ang), blobSeed + Math.sin(ang)));
          const vx = cx + Math.cos(ang) * r;
          const vy = cy + Math.sin(ang) * r;
          if (v === 0) ctx.moveTo(vx, vy);
          else ctx.lineTo(vx, vy);
        }
        ctx.closePath();
        ctx.fill();
      }
      // 毛細管現象: 和紙の繊維に沿って細く染みる
      if (rand() < b * 0.3) {
        const ang = rand() * Math.PI * 2;
        const len = radius * (1.1 + rand());
        const bend = (rand() - 0.5) * len * 0.5;
        ctx.strokeStyle = thinRgba(0.08 * b * inkAmt);
        ctx.lineWidth = Math.max(0.5, 0.6 * scale);
        ctx.beginPath();
        ctx.moveTo(x + Math.cos(ang) * radius * 0.5, y + Math.sin(ang) * radius * 0.5);
        ctx.quadraticCurveTo(
          x + Math.cos(ang) * len * 0.6 - Math.sin(ang) * bend,
          y + Math.sin(ang) * len * 0.6 + Math.cos(ang) * bend,
          x + Math.cos(ang) * len,
          y + Math.sin(ang) * len,
        );
        ctx.stroke();
      }
    },

    widthFor(pressure) {
      const s = settings();
      return lerp(s.minWidth * renderer.scale, s.maxWidth * renderer.scale, pressure);
    },

    fade(dtMs) {
      const speed = settings().fadeSpeed;
      if (speed <= 0) return;
      // 乗法（濃い線を薄める）＋ 加算（8bit 丸めの残像を必ず白へ戻す）の二段構え
      fadeMulAcc += dtMs * speed;
      fadeAddAcc += dtMs * speed;
      if (fadeMulAcc >= FADE.multiplyIntervalMs) {
        fadeMulAcc %= FADE.multiplyIntervalMs;
        fullRect(`rgba(255,255,255,${FADE.multiplyAlpha})`, "source-over");
      }
      if (fadeAddAcc >= FADE.additiveIntervalMs) {
        fadeAddAcc %= FADE.additiveIntervalMs;
        fullRect("rgb(1,1,1)", "lighter");
      }
    },

    clear() {
      fullRect("#fff", "source-over");
    },
  };

  return renderer;
};

/* ───────────── 和紙 ───────────── */

/** 和紙の地色・繊維・奥行きを 1 枚の静的テクスチャとして生成する（乗算で重ねる） */
export const paintPaper = (
  canvas: HTMLCanvasElement,
  w: number,
  h: number,
  paperColor: string,
  rand: () => number = Math.random,
): void => {
  canvas.width = Math.max(1, Math.floor(w));
  canvas.height = Math.max(1, Math.floor(h));
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const paper = hexToRgb(paperColor);

  // 地色＋漉きむら（粒子）。読み戻しを避けるため ImageData を直接組み立てる
  const img = ctx.createImageData(canvas.width, canvas.height);
  const px = img.data;
  for (let k = 0; k < px.length; k += 4) {
    const g = (rand() - 0.5) * 7;
    px[k] = paper.r + g;
    px[k + 1] = paper.g + g;
    px[k + 2] = paper.b + g * 0.9;
    px[k + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);

  // 楮の繊維
  const fibers = Math.round((canvas.width * canvas.height) / 1400);
  ctx.lineCap = "round";
  for (let k = 0; k < fibers; k++) {
    const x = rand() * canvas.width;
    const y = rand() * canvas.height;
    const len = 6 + rand() * 34;
    const a = rand() * Math.PI * 2;
    const bend = (rand() - 0.5) * len * 0.6;
    ctx.strokeStyle = `rgba(150,138,112,${0.04 + rand() * 0.07})`;
    ctx.lineWidth = 0.3 + rand() * 0.5;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(
      x + Math.cos(a) * len * 0.5 - Math.sin(a) * bend,
      y + Math.sin(a) * len * 0.5 + Math.cos(a) * bend,
      x + Math.cos(a) * len,
      y + Math.sin(a) * len,
    );
    ctx.stroke();
  }

  // 奥行き（周縁がわずかに沈む）
  const vignette = ctx.createRadialGradient(
    canvas.width / 2,
    canvas.height / 2,
    Math.min(canvas.width, canvas.height) * 0.35,
    canvas.width / 2,
    canvas.height / 2,
    Math.hypot(canvas.width, canvas.height) * 0.6,
  );
  vignette.addColorStop(0, "rgba(120,105,80,0)");
  vignette.addColorStop(1, "rgba(120,105,80,0.07)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
};

/** インク層と和紙層を乗算で合成し、1 枚の画像にする */
export const composeImage = (
  ink: HTMLCanvasElement,
  paper: HTMLCanvasElement,
  width: number = ink.width,
  height: number = ink.height,
): HTMLCanvasElement => {
  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  const ctx = out.getContext("2d");
  if (!ctx) return out;
  ctx.drawImage(ink, 0, 0, width, height);
  ctx.globalCompositeOperation = "multiply";
  ctx.drawImage(paper, 0, 0, width, height);
  return out;
};

/** 一覧に出す見本画像。インク層と和紙を合成し、幅 width に縮めた JPEG の data URL にする */
export const thumbnailOf = (ink: HTMLCanvasElement, paper: HTMLCanvasElement, width = 480): string => {
  const height = Math.max(1, Math.round((width * ink.height) / Math.max(1, ink.width)));
  return composeImage(ink, paper, width, height).toDataURL("image/jpeg", 0.8);
};

/** 区間の継ぎ目で、毛の線を直前の区間へ重ねる長さ [px] */
const SEAM_OVERLAP = 0.5;

/** 淡墨の色。墨の色を、わずかに青みのある灰へ寄せる */
const tintThin = (c: { r: number; g: number; b: number }) => ({
  r: Math.round(lerp(c.r, 74, 0.3)),
  g: Math.round(lerp(c.g, 84, 0.3)),
  b: Math.round(lerp(c.b, 102, 0.3)),
});
