"use client";

/**
 * InkJazzInstallation
 * 墨絵 × ジャズ。体験者の「気配」とジャズの「即興」が 1 対 1 で対話する、動く一枚の和紙。
 *
 * - 描画: p5.js（インスタンスモード）＋ Canvas2D による毛筆モデル
 * - 音響: Tone.js（Player の playbackRate / volume / lowpass を静けさで可変）
 * - 気配: いまはポインタの動きで代用。将来はセンサー値を addMotion() に渡すだけで差し替えられる
 *
 * 音源は /public/audio/jazz.mp3 に置く（プレースホルダー）。無くても描画は動き続ける。
 * ブラウザの自動再生制限のため、音は和紙のどこかに最初に触れた瞬間（クリック/タップ/キー）に始まる。
 */

import { useEffect, useRef } from "react";
import type p5 from "p5";

/* ────────────────────────────── 設定 ────────────────────────────── */

export const AUDIO_SRC = "/audio/jazz.mp3";

/** 墨の色（わずかに青みを帯びた黒）。インク層は純白地に描き、和紙の色は乗算レイヤーで与える */
const INK = { r: 16, g: 14, b: 19 };
/** 和紙の地色（乗算レイヤー） */
const PAPER = { r: 246, g: 242, b: 232 };

export const PRESENCE = {
  /** 運動エネルギーの減衰時定数 [s] */
  energyTau: 0.35,
  /** 乱れが立ち上がる速さ [s] */
  riseTau: 0.15,
  /** 静けさが戻る遅さ [s] */
  fallTau: 2.5,
  /** この運動エネルギー（画面対角で正規化）で乱れが飽和する */
  energyRef: 0.06,
} as const;

export const FADE = {
  /** 乗法的な減衰: この間隔ごとに白をこのアルファで重ねる */
  multiplyIntervalMs: 1000,
  multiplyAlpha: 0.012,
  /** 線形の減衰: この間隔ごとに RGB を +1 加算（8bit 丸めによる残像を確実に消す） */
  additiveIntervalMs: 2000,
} as const;

export const COVERAGE = {
  /** 被覆率がこれを超えると描く量を抑える（余白 9 割以上を保つ） */
  target: 0.06,
  /** 測定間隔 [ms] と縮小幅 [px] */
  intervalMs: 2000,
  sampleWidth: 96,
  /** これより暗い画素を「墨がある」とみなす（0-255 の輝度） */
  darkThreshold: 200,
} as const;

const BRISTLE_COUNT = 40;

/* ───────────────────────────── 純粋関数 ───────────────────────────── */

export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
/** 時定数 tau の一次遅れで dt 秒進めた時の追従率 */
const follow = (dt: number, tau: number): number => 1 - Math.exp(-dt / tau);
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

export interface PresenceState {
  /** 直近の運動エネルギー（画面対角で正規化した移動量の減衰和） */
  energy: number;
  /** 気配の乱れ 0..1（静けさ = 1 - disturbance） */
  disturbance: number;
}

export const createPresence = (): PresenceState => ({ energy: 0, disturbance: 0 });

/** 気配センサーからの移動量（画面対角で正規化）を加える */
export const addMotion = (s: PresenceState, normalizedDistance: number): PresenceState => ({
  ...s,
  energy: s.energy + Math.max(0, normalizedDistance),
});

/**
 * 気配スコアを dt 秒進める。乱れは速く立ち上がり、静けさはゆっくり戻る（非対称な一次遅れ）。
 */
export const stepPresence = (s: PresenceState, dt: number): PresenceState => {
  const energy = s.energy * Math.exp(-dt / PRESENCE.energyTau);
  const motion = clamp01(energy / PRESENCE.energyRef);
  const tau = motion > s.disturbance ? PRESENCE.riseTau : PRESENCE.fallTau;
  const disturbance = clamp01(s.disturbance + (motion - s.disturbance) * follow(dt, tau));
  return { energy, disturbance };
};

export const stillnessOf = (s: PresenceState): number => 1 - s.disturbance;

export interface AudioParams {
  playbackRate: number;
  gainDb: number;
  cutoffHz: number;
}

/** 静けさ → 音。静寂で本来の速さと音量、揺らぎで遅く・小さく・遠く（こもる）なる */
export const audioParams = (stillness: number): AudioParams => {
  const t = Math.pow(clamp01(stillness), 1.5);
  return {
    playbackRate: lerp(0.62, 1, t),
    gainDb: 20 * Math.log10(lerp(0.1, 1, t)),
    cutoffHz: 900 * Math.pow(18000 / 900, t),
  };
};

export interface BrushInput {
  /** 筆の速さ（基準速度で正規化）0..1 */
  speedNorm: number;
  /** 気配の静けさ 0..1 */
  stillness: number;
  /** 筆に残った墨の量 0..1 */
  ink: number;
  /** 音の強さ 0..1 */
  audioLevel: number;
  /** 起筆〜終筆の筆圧エンベロープ 0..1 */
  envelope: number;
  /** 筆圧の抑揚（ゆっくりした Perlin Noise）0..1 */
  grain: number;
}

export interface BrushState {
  /** 筆圧 0..1（0 = 穂先だけ、1 = 筆の腹まで） */
  pressure: number;
  /** 乾き（かすれ）0..1 */
  dryness: number;
  /** にじみ 0..1 */
  bleed: number;
}

/**
 * 筆の動力学。
 * 遅い・静か・墨たっぷり → 腹で押し、潤ってにじむ。
 * 速い・乱れ・墨切れ     → 穂先で走り、かすれる。
 */
export const brushDynamics = (i: BrushInput): BrushState => {
  const u = clamp01(i.speedNorm);
  const s = clamp01(i.stillness);
  const d = 1 - s;
  const ink = clamp01(i.ink);
  const pressure = clamp01(
    clamp01(i.envelope) *
      (0.3 + 0.7 * Math.pow(1 - u, 0.8)) *
      (0.75 + 0.5 * clamp01(i.audioLevel)) *
      (0.6 + 0.65 * clamp01(i.grain)),
  );
  const dryness = clamp01(
    0.55 * u + 0.75 * d + 0.6 * Math.pow(1 - ink, 1.5) - 0.3 * s * (1 - u),
  );
  const bleed = clamp01((1 - u) * (1 - u) * (0.35 + 0.65 * s) * ink * (1 - 0.6 * d));
  return { pressure, dryness, bleed };
};

/** RGBA 画素列から「墨がある」画素の比率を求める */
export const measureCoverage = (
  rgba: ArrayLike<number>,
  darkThreshold: number = COVERAGE.darkThreshold,
): number => {
  const n = Math.floor(rgba.length / 4);
  if (n === 0) return 0;
  let dark = 0;
  for (let k = 0; k < n; k++) {
    const o = k * 4;
    const luma = 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
    if (luma < darkThreshold) dark++;
  }
  return dark / n;
};

/** 被覆率が目標を超えたら休符を長く、フレーズを短くする */
export const coverageRegulation = (
  coverage: number,
): { restScale: number; strokeScale: number } => {
  const excess = Math.max(0, coverage - COVERAGE.target);
  return { restScale: 1 + excess * 60, strokeScale: 1 / (1 + excess * 30) };
};

/* ───────────────────────────── 筆の主体 ───────────────────────────── */

interface Bristle {
  /** 筆の断面上の位置 -1..1 */
  offset: number;
  /** 含む墨の量 */
  capacity: number;
  /** 太さの個体差 */
  width: number;
  seed: number;
}

interface Brush {
  x: number;
  y: number;
  heading: number;
  speed: number;
  ink: number;
  phase: "rest" | "stroke";
  phaseTime: number;
  phaseDuration: number;
  ending: "harai" | "tome";
  curvature: number;
  dwell: number;
  travel: number;
  width: number;
  seed: number;
}

const createBristles = (rand: () => number): Bristle[] =>
  Array.from({ length: BRISTLE_COUNT }, (_, i) => ({
    offset: -1 + (2 * (i + 0.5)) / BRISTLE_COUNT + (rand() - 0.5) * 0.03,
    capacity: 0.75 + 0.25 * rand(),
    width: 0.7 + 0.6 * rand(),
    seed: rand() * 1000,
  }));

/* ───────────────────────────── 和紙 ───────────────────────────── */

/** 和紙の地色・繊維・奥行きを 1 枚の静的テクスチャとして生成する（乗算で重ねる） */
const paintPaper = (canvas: HTMLCanvasElement, w: number, h: number): void => {
  canvas.width = Math.max(1, Math.floor(w));
  canvas.height = Math.max(1, Math.floor(h));
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  // 地色＋漉きむら（粒子）。読み戻しを避けるため ImageData を直接組み立てる
  const img = ctx.createImageData(canvas.width, canvas.height);
  const px = img.data;
  for (let k = 0; k < px.length; k += 4) {
    const g = (Math.random() - 0.5) * 7;
    px[k] = PAPER.r + g;
    px[k + 1] = PAPER.g + g;
    px[k + 2] = PAPER.b + g * 0.9;
    px[k + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);

  // 楮の繊維
  const fibers = Math.round((canvas.width * canvas.height) / 1400);
  ctx.lineCap = "round";
  for (let k = 0; k < fibers; k++) {
    const x = Math.random() * canvas.width;
    const y = Math.random() * canvas.height;
    const len = 6 + Math.random() * 34;
    const a = Math.random() * Math.PI * 2;
    const bend = (Math.random() - 0.5) * len * 0.6;
    ctx.strokeStyle = `rgba(150,138,112,${0.04 + Math.random() * 0.07})`;
    ctx.lineWidth = 0.3 + Math.random() * 0.5;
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

/* ───────────────────────────── 音響 ───────────────────────────── */

type ToneModule = typeof import("tone");

interface AudioEngine {
  apply(stillness: number): void;
  /** 0..1。音が鳴っていなければ null */
  level(): number | null;
  dispose(): void;
}

const createAudioEngine = (Tone: ToneModule): AudioEngine => {
  const filter = new Tone.Filter({ type: "lowpass", frequency: 18000, rolloff: -12 }).toDestination();
  const meter = new Tone.Meter({ normalRange: true, smoothing: 0.85 });
  const player = new Tone.Player({ loop: true, fadeIn: 2, fadeOut: 1 });
  player.connect(filter);
  player.connect(meter);

  let ready = false;
  let disposed = false;
  let lastRate = 1;

  player
    .load(AUDIO_SRC)
    .then(() => {
      if (disposed) return;
      ready = true;
      player.start();
    })
    .catch(() => {
      // 音源が未配置でも、和紙は無音のまま描き続ける
    });

  return {
    apply(stillness) {
      if (!ready || disposed) return;
      const p = audioParams(stillness);
      if (Math.abs(p.playbackRate - lastRate) > 0.002) {
        player.playbackRate = p.playbackRate;
        lastRate = p.playbackRate;
      }
      player.volume.rampTo(p.gainDb, 0.15);
      filter.frequency.rampTo(p.cutoffHz, 0.15);
    },
    level() {
      if (!ready || disposed || player.state !== "started") return null;
      const v = meter.getValue();
      const n = typeof v === "number" ? v : (v[0] ?? 0);
      return clamp01(n * 3);
    },
    dispose() {
      disposed = true;
      try {
        if (player.state === "started") player.stop();
      } catch {
        // 停止済み
      }
      player.dispose();
      meter.dispose();
      filter.dispose();
    },
  };
};

/* ───────────────────────────── スケッチ ───────────────────────────── */

interface Shared {
  presence: PresenceState;
  audio: AudioEngine | null;
  /** スケッチ側の後始末（タイマ等）。アンマウント時に呼ぶ */
  cleanups: (() => void)[];
}

const createSketch =
  (shared: Shared, paper: HTMLCanvasElement) =>
  (p: p5): void => {
    let ctx: CanvasRenderingContext2D;
    let canvasEl: HTMLCanvasElement;
    const sampler = document.createElement("canvas");
    const samplerCtx = sampler.getContext("2d", { willReadFrequently: true });

    let scale = 1;
    let lastMs = 0;
    let clockS = 0;
    let fadeMulAcc = 0;
    let fadeAddAcc = 0;
    let coverageAcc = 0;
    let regulation = { restScale: 1, strokeScale: 1 };
    let audioLevel = 0;
    let audioAcc = 0;
    const recentCenters: { x: number; y: number }[] = [];

    const bristles = createBristles(Math.random);
    const brush: Brush = {
      x: 0,
      y: 0,
      heading: 0,
      speed: 0,
      ink: 0,
      phase: "rest",
      phaseTime: 0,
      phaseDuration: 1.2,
      ending: "harai",
      curvature: 0,
      dwell: 0,
      travel: 0,
      width: 0,
      seed: Math.random() * 1000,
    };

    const inkRgba = (a: number) => `rgba(${INK.r},${INK.g},${INK.b},${a})`;

    const fillWhite = () => {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvasEl.width, canvasEl.height);
      ctx.restore();
    };

    const layoutPaper = () => {
      paintPaper(paper, p.windowWidth, p.windowHeight);
      scale = Math.min(p.windowWidth, p.windowHeight) / 900;
    };

    // リサイズ中は和紙を CSS で伸ばしておき、落ち着いてから一度だけ漉き直す
    let paperTimer: ReturnType<typeof setTimeout> | undefined;
    shared.cleanups.push(() => clearTimeout(paperTimer));

    /** 新しいフレーズ（ストローク）を始める。最近描いた場所から遠い余白を選ぶ */
    const beginStroke = () => {
      const w = p.windowWidth;
      const h = p.windowHeight;
      let best = { x: w / 2, y: h / 2, score: -1 };
      for (let k = 0; k < 8; k++) {
        const x = w * (0.15 + Math.random() * 0.7);
        const y = h * (0.15 + Math.random() * 0.7);
        let score = Infinity;
        for (const c of recentCenters) score = Math.min(score, Math.hypot(c.x - x, c.y - y));
        if (score > best.score) best = { x, y, score };
      }
      recentCenters.push({ x: best.x, y: best.y });
      if (recentCenters.length > 6) recentCenters.shift();

      brush.x = best.x;
      brush.y = best.y;
      brush.heading = Math.random() * Math.PI * 2;
      brush.speed = 0;
      brush.ink = 1;
      brush.phase = "stroke";
      brush.phaseTime = 0;
      brush.phaseDuration = (2.5 + Math.random() * 4.5) * regulation.strokeScale;
      brush.ending = Math.random() < 0.6 ? "harai" : "tome";
      brush.curvature = (Math.random() - 0.5) * 1.6;
      brush.dwell = 0;
      brush.travel = 0;
      brush.width = 0;
    };

    const beginRest = (stillness: number) => {
      brush.phase = "rest";
      brush.phaseTime = 0;
      brush.phaseDuration =
        (1.8 + Math.random() * 3.2) * regulation.restScale * (1 + (1 - stillness));
    };

    /** 毛の束を (x0,y0)→(x1,y1) に走らせる。かすれは走行距離に沿った Perlin Noise の隙間で表す */
    const drawBristles = (
      x0: number,
      y0: number,
      x1: number,
      y1: number,
      w0: number,
      w1: number,
      travel0: number,
      state: BrushState,
    ) => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dist = Math.hypot(dx, dy);
      if (dist < 0.05) return;
      const nx = -dy / dist;
      const ny = dx / dist;
      const steps = Math.max(1, Math.ceil(dist / Math.max(1, 1.5 * scale)));
      const k = state.dryness;
      const reach = 0.25 + 0.85 * state.pressure;
      const gapFreq = 0.045 / Math.max(0.4, scale);
      const inkAlpha = Math.pow(brush.ink, 0.6);

      // 毎フレーム別々に描くため、丸キャップだと継ぎ目で墨が二重になり網目が出る。平キャップで繋ぐ
      ctx.lineCap = "butt";
      ctx.lineJoin = "round";

      // にじみの暈（かさ）: 動いている間は連続した帯として薄く広げる（塊を置くと数珠状になる）
      const haloAlpha = 0.05 * state.bleed * inkAlpha;
      if (haloAlpha > 0.004) {
        ctx.strokeStyle = inkRgba(haloAlpha);
        ctx.lineWidth = ((w0 + w1) / 2) * (1.05 + 0.9 * state.bleed);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }

      // 起筆: 穂先を紙に置いた瞬間の丸い溜まり（平キャップのままだと入りが四角く切れる）
      if (travel0 === 0) {
        ctx.fillStyle = inkRgba(0.5 * inkAlpha);
        ctx.beginPath();
        ctx.ellipse(x0, y0, Math.max(0.6, w0 * 0.45 * reach), Math.max(0.6, w0 * 0.38 * reach), Math.atan2(dy, dx), 0, Math.PI * 2);
        ctx.fill();
      }

      // 潤いのある芯（濡れている時だけ、毛の隙間を墨で満たす）
      const coreAlpha = 0.28 * (1 - k) * inkAlpha;
      if (coreAlpha > 0.01) {
        ctx.strokeStyle = inkRgba(coreAlpha);
        ctx.lineWidth = Math.max(0.5, ((w0 + w1) / 2) * 0.55 * reach);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }

      for (const b of bristles) {
        if (Math.abs(b.offset) > reach) continue; // 筆圧が弱いと穂先の毛だけが紙に触れる
        const threshold = k * 0.78 - 0.06 + 0.25 * Math.abs(b.offset) * k;
        const alpha = inkAlpha * b.capacity * lerp(0.85, 0.3, k);
        if (alpha < 0.01) continue;

        ctx.strokeStyle = inkRgba(alpha);
        ctx.lineWidth = Math.max(0.45, (((w0 + w1) / 2) / BRISTLE_COUNT) * 2.4 * b.width * (1 - 0.45 * k));
        ctx.beginPath();
        let penDown = false;
        for (let j = 0; j <= steps; j++) {
          const f = j / steps;
          const tr = travel0 + dist * f;
          const wj = lerp(w0, w1, f);
          const visible = p.noise(b.seed * 7.3, tr * gapFreq) > threshold;
          if (!visible) {
            penDown = false;
            continue;
          }
          // 毛羽立ち: 乾くほど毛が広がり、ばらける
          const splay = 1 + 0.35 * k + k * 0.7 * (p.noise(b.seed, tr * 0.01) - 0.5) * 2;
          const wobble = (p.noise(b.seed + 3, tr * 0.02) - 0.5) * wj * 0.08;
          const off = b.offset * (wj / 2) * splay + wobble;
          const px = lerp(x0, x1, f) + nx * off;
          const py = lerp(y0, y1, f) + ny * off;
          if (penDown) ctx.lineTo(px, py);
          else ctx.moveTo(px, py);
          penDown = true;
        }
        ctx.stroke();
      }
    };

    /** にじみ: 輪郭の揺らぐ放射グラデーションを重ね、時々繊維に沿って墨が走る */
    const drawBleed = (x: number, y: number, width: number, state: BrushState) => {
      // 塊としてのにじみは、筆が滞留している時だけ
      const slow = 1 - smoothstep(4 * scale, 18 * scale, brush.speed);
      const b = state.bleed * slow;
      if (b < 0.04 || brush.ink < 0.02) return;
      const inkAmt = Math.pow(brush.ink, 0.8);
      const radius = Math.max(1.5, width * 0.5) * (1 + 1.6 * b + Math.min(brush.dwell, 4) * 0.45);
      const blobs = b > 0.6 ? 2 : 1;
      for (let n = 0; n < blobs; n++) {
        const cx = x + (Math.random() - 0.5) * width * 0.6;
        const cy = y + (Math.random() - 0.5) * width * 0.6;
        const a = 0.03 * b * inkAmt;
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
        g.addColorStop(0, inkRgba(a));
        g.addColorStop(0.55, inkRgba(a * 0.5));
        g.addColorStop(1, inkRgba(0));
        ctx.fillStyle = g;
        ctx.beginPath();
        const verts = 18;
        const blobSeed = Math.random() * 100;
        for (let v = 0; v <= verts; v++) {
          const ang = (v / verts) * Math.PI * 2;
          const r = radius * (0.78 + 0.44 * p.noise(blobSeed + Math.cos(ang), blobSeed + Math.sin(ang)));
          const vx = cx + Math.cos(ang) * r;
          const vy = cy + Math.sin(ang) * r;
          if (v === 0) ctx.moveTo(vx, vy);
          else ctx.lineTo(vx, vy);
        }
        ctx.closePath();
        ctx.fill();
      }
      // 毛細管現象: 和紙の繊維に沿って細く染みる
      if (Math.random() < b * 0.15) {
        const ang = Math.random() * Math.PI * 2;
        const len = radius * (1.2 + Math.random());
        const bend = (Math.random() - 0.5) * len * 0.5;
        ctx.strokeStyle = inkRgba(0.08 * b * inkAmt);
        ctx.lineWidth = 0.6;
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
    };

    /** 消失の美: 乗法（濃い線を薄める）＋ 加算（残像を必ず白へ戻す）の二段構え */
    const fade = (dtMs: number) => {
      fadeMulAcc += dtMs;
      fadeAddAcc += dtMs;
      if (fadeMulAcc >= FADE.multiplyIntervalMs) {
        fadeMulAcc %= FADE.multiplyIntervalMs;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalCompositeOperation = "source-over";
        ctx.fillStyle = `rgba(255,255,255,${FADE.multiplyAlpha})`;
        ctx.fillRect(0, 0, canvasEl.width, canvasEl.height);
        ctx.restore();
      }
      if (fadeAddAcc >= FADE.additiveIntervalMs) {
        fadeAddAcc %= FADE.additiveIntervalMs;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalCompositeOperation = "lighter";
        ctx.fillStyle = "rgb(1,1,1)";
        ctx.fillRect(0, 0, canvasEl.width, canvasEl.height);
        ctx.restore();
      }
    };

    const sampleCoverage = (dtMs: number) => {
      coverageAcc += dtMs;
      if (coverageAcc < COVERAGE.intervalMs || !samplerCtx) return;
      coverageAcc = 0;
      const sw = COVERAGE.sampleWidth;
      const sh = Math.max(1, Math.round((sw * canvasEl.height) / canvasEl.width));
      sampler.width = sw;
      sampler.height = sh;
      samplerCtx.drawImage(canvasEl, 0, 0, sw, sh);
      regulation = coverageRegulation(measureCoverage(samplerCtx.getImageData(0, 0, sw, sh).data));
    };

    p.setup = () => {
      const renderer = p.createCanvas(p.windowWidth, p.windowHeight);
      // p5 v2 は createCanvas で密度を既定値に戻すため、生成後に上限 2 を設定する
      p.pixelDensity(Math.min(window.devicePixelRatio || 1, 2));
      canvasEl = renderer.elt as HTMLCanvasElement;
      canvasEl.style.display = "block";
      const c = canvasEl.getContext("2d");
      if (!c) throw new Error("Canvas2D is unavailable");
      ctx = c;
      p.noiseDetail(4, 0.5);
      p.noiseSeed(Math.floor(Math.random() * 1e6));
      fillWhite();
      layoutPaper();
      beginRest(1);
      brush.phaseDuration = 1.2; // 最初の一筆まで少しだけ間を置く
      lastMs = performance.now();
    };

    p.draw = () => {
      const now = performance.now();
      // タブ復帰時などの大きな飛びは抑える
      const dtMs = Math.min(50, Math.max(0, now - lastMs));
      lastMs = now;
      const dt = dtMs / 1000;
      clockS += dt;

      shared.presence = stepPresence(shared.presence, dt);
      const stillness = stillnessOf(shared.presence);
      const d = 1 - stillness;

      // 音: 10Hz 程度で反映。鳴っていなければノイズで「呼吸」させる
      audioAcc += dtMs;
      if (audioAcc >= 100) {
        audioAcc = 0;
        shared.audio?.apply(stillness);
      }
      const measured = shared.audio?.level() ?? null;
      const targetLevel = measured ?? 0.3 + 0.35 * p.noise(clockS * 0.8, 77);
      audioLevel += (targetLevel - audioLevel) * follow(dt, 0.12);

      fade(dtMs);
      sampleCoverage(dtMs);

      brush.phaseTime += dt;
      if (brush.phase === "rest") {
        if (brush.phaseTime >= brush.phaseDuration) beginStroke();
        return;
      }

      const t = brush.phaseTime / brush.phaseDuration;
      const ending = smoothstep(0.8, 1, t);

      // 速度: Perlin Noise による緩急（スウィング）＋ 気配の乱れによる躊躇・擦り切れ
      const vn = p.noise(clockS * 0.35, brush.seed);
      let target = lerp(25, 340, vn * vn) * scale;
      const stall = p.noise(clockS * 1.7, brush.seed + 50);
      if (stall < 0.35) target *= 1 + d * 1.5; // 擦り切れるように走る
      else target *= 1 - d * clamp01(0.4 + stall) * 0.95; // 止まってその場でボケる
      if (brush.ending === "harai") target *= 1 + 2 * ending;
      else target *= 1 - smoothstep(0.8, 0.95, t);
      brush.speed += (target - brush.speed) * follow(dt, 0.35);

      // 方向: 固有の曲率＋ノイズ＋乱れの震え。画面端では中央へ戻る
      brush.heading +=
        (brush.curvature + (p.noise(clockS * 0.25, brush.seed + 100) - 0.5) * 2.4) * dt +
        d * (Math.random() - 0.5) * 3 * dt;
      const w = p.windowWidth;
      const h = p.windowHeight;
      const edge = Math.max(
        smoothstep(0.12, 0.02, brush.x / w),
        smoothstep(0.88, 0.98, brush.x / w),
        smoothstep(0.12, 0.02, brush.y / h),
        smoothstep(0.88, 0.98, brush.y / h),
      );
      if (edge > 0) {
        const toCenter = Math.atan2(h / 2 - brush.y, w / 2 - brush.x);
        const diff = Math.atan2(Math.sin(toCenter - brush.heading), Math.cos(toCenter - brush.heading));
        brush.heading += diff * edge * 3 * dt;
      }

      const x0 = brush.x;
      const y0 = brush.y;
      brush.x += Math.cos(brush.heading) * brush.speed * dt;
      brush.y += Math.sin(brush.heading) * brush.speed * dt;
      const dist = Math.hypot(brush.x - x0, brush.y - y0);

      // 起筆は強く押し、払いでは抜ける
      let envelope = t < 0.06 ? lerp(0.6, 1, t / 0.06) : 1;
      if (brush.ending === "harai") envelope *= 1 - 0.92 * ending;
      else envelope *= 1 - smoothstep(0.97, 1, t);

      const state = brushDynamics({
        speedNorm: brush.speed / (400 * scale),
        stillness,
        ink: brush.ink,
        audioLevel,
        envelope,
        grain: p.noise(clockS * 0.9, brush.seed + 200),
      });

      const minW = 1.2 * scale;
      const maxW = 34 * scale;
      const width = lerp(minW, maxW, state.pressure);
      const prevWidth = brush.width || width;

      drawBristles(x0, y0, brush.x, brush.y, prevWidth, width, brush.travel, state);

      brush.dwell = brush.speed < 12 * scale ? brush.dwell + dt : Math.max(0, brush.dwell - dt * 2);
      drawBleed(brush.x, brush.y, width, state);

      brush.travel += dist;
      brush.width = width;
      brush.ink = clamp01(
        brush.ink -
          (dist / Math.max(0.4, scale)) * (0.00045 + 0.0006 * d) * (0.5 + state.pressure) -
          dt * 0.02 * state.bleed,
      );

      if (t >= 1 || brush.ink < 0.03) beginRest(stillness);
    };

    p.windowResized = () => {
      // resizeCanvas は内容を消すので、墨の跡を退避して戻す
      const keep = document.createElement("canvas");
      keep.width = canvasEl.width;
      keep.height = canvasEl.height;
      keep.getContext("2d")?.drawImage(canvasEl, 0, 0);
      p.resizeCanvas(p.windowWidth, p.windowHeight);
      fillWhite();
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(keep, 0, 0);
      ctx.restore();
      scale = Math.min(p.windowWidth, p.windowHeight) / 900;
      clearTimeout(paperTimer);
      paperTimer = setTimeout(layoutPaper, 250);
      brush.x = Math.min(brush.x, p.windowWidth);
      brush.y = Math.min(brush.y, p.windowHeight);
    };
  };

/* ───────────────────────────── コンポーネント ───────────────────────────── */

export default function InkJazzInstallation() {
  const hostRef = useRef<HTMLDivElement>(null);
  const paperRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    const paper = paperRef.current;
    if (!host || !paper) return;

    let disposed = false;
    let instance: p5 | null = null;
    let audioCtx: AudioContext | null = null;
    const shared: Shared = { presence: createPresence(), audio: null, cleanups: [] };
    let last: { x: number; y: number } | null = null;

    // 気配: ポインタの移動量を画面対角で正規化して積む
    const onMove = (e: PointerEvent) => {
      if (last) {
        const diag = Math.hypot(window.innerWidth, window.innerHeight) || 1;
        shared.presence = addMotion(shared.presence, Math.hypot(e.clientX - last.x, e.clientY - last.y) / diag);
      }
      last = { x: e.clientX, y: e.clientY };
    };
    const onLeave = () => {
      last = null;
    };

    // 自動再生制限: AudioContext は「ユーザー操作として認められるイベント」の中で同期的に生成・再開する。
    // タッチの pointerdown は操作と認められないため、pointerup / touchend / keydown で受ける。
    // Tone.js は読み込んだ瞬間に既定の AudioContext を作るため、操作後に動的 import して自前の文脈を渡す。
    const gestures = ["pointerup", "touchend", "keydown"] as const;
    const removeGestureListeners = () => {
      for (const g of gestures) window.removeEventListener(g, onGesture);
    };
    function onGesture() {
      if (disposed) return;
      if (audioCtx) {
        // 生成済みでも再開できていなければ、次の操作で再挑戦する
        if (audioCtx.state === "running") removeGestureListeners();
        else void audioCtx.resume().catch(() => {});
        return;
      }
      const ctx = new AudioContext({ latencyHint: "playback" });
      audioCtx = ctx;
      ctx
        .resume()
        .then(() => {
          if (ctx.state === "running") removeGestureListeners();
        })
        .catch(() => {});
      import("tone")
        .then((Tone) => {
          if (disposed) return;
          // Tone が読み込み時に作った既定の文脈は使わないので閉じる
          const initial = Tone.getContext();
          Tone.setContext(ctx);
          if (initial instanceof Tone.Context && initial.rawContext !== ctx) {
            void initial.close().catch(() => {});
          }
          shared.audio = createAudioEngine(Tone);
        })
        .catch(() => {
          // 音が使えなければ無音のまま描き続ける
        });
    }

    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    for (const g of gestures) window.addEventListener(g, onGesture);

    import("p5")
      .then(({ default: P5 }) => {
        if (disposed) return;
        instance = new P5(createSketch(shared, paper), host);
      })
      .catch((err: unknown) => {
        console.error("[InkJazzInstallation] failed to initialise", err);
      });

    return () => {
      disposed = true;
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      removeGestureListeners();
      shared.audio?.dispose();
      shared.audio = null;
      void audioCtx?.close().catch(() => {});
      audioCtx = null;
      instance?.remove();
      instance = null;
      for (const fn of shared.cleanups) fn();
      shared.cleanups = [];
    };
  }, []);

  return (
    <div
      aria-hidden
      style={{
        position: "fixed",
        inset: 0,
        overflow: "hidden",
        background: "#fff",
        cursor: "none",
        touchAction: "none",
        userSelect: "none",
      }}
    >
      <div ref={hostRef} style={{ position: "absolute", inset: 0 }} />
      <canvas
        ref={paperRef}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          mixBlendMode: "multiply",
          pointerEvents: "none",
        }}
      />
    </div>
  );
}
