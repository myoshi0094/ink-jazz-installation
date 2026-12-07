"use client";

/**
 * InkJazzInstallation
 * 墨絵 × ジャズ。体験者の「気配」とジャズの「即興」が 1 対 1 で対話する、動く一枚の和紙。
 *
 * - 描画: p5.js（インスタンスモード）の描画ループ ＋ 共通の毛筆レンダラー（src/lib/ink/renderer.ts）
 * - 音響: Tone.js（Player の playbackRate / volume / lowpass を静けさで可変）
 * - 気配: いまはポインタの動きで代用。将来はセンサー値を addMotion() に渡すだけで差し替えられる
 * - 筆の設定: settings で渡す。値が変わると次のフレームから反映される（省略時は初期の筆）
 * - mode="hand" では自動の筆を止め、ドラッグした通りに同じ筆で描く（エディタで質感を確かめる用）
 *
 * 音源は /public/audio/jazz.mp3 に置く（プレースホルダー）。無くても描画は動き続ける。
 * ブラウザの自動再生制限のため、音は和紙のどこかに最初に触れた瞬間（クリック/タップ/キー）に始まる。
 */

import { useEffect, useRef, type RefObject } from "react";
import type p5 from "p5";
import {
  addMotion,
  audioParams,
  createPresence,
  stepPresence,
  stillnessOf,
  type PresenceState,
} from "@/lib/ink/dynamics";
import { createAutoBrush, createCoverageMonitor, type AutoBrush } from "@/lib/ink/autoBrush";
import { DEFAULT_ERASER, createEraser, type Eraser, type EraserOptions } from "@/lib/ink/eraser";
import { createHandBrush, type HandBrush } from "@/lib/ink/handBrush";
import { createHandPlayer, createHandRecorder, type HandDrawing, type HandRecorder } from "@/lib/ink/handDrawing";
import { clamp01, follow } from "@/lib/ink/math";
import { INK_NOISE_SEED, createNoise, seededRandom } from "@/lib/ink/noise";
import { createCanvasHistory, type CanvasHistory } from "@/lib/ink/history";
import { composeImage, createInkRenderer, paintPaper, thumbnailOf } from "@/lib/ink/renderer";
import { DEFAULT_SETTINGS, type BrushSettings } from "@/lib/ink/settings";

export const AUDIO_SRC = "/audio/jazz.mp3";

/** この属性を持つ要素の上でのポインタの動きは「気配」として数えない（操作パネルなど） */
export const IGNORE_PRESENCE_ATTR = "data-ink-ignore-presence";

export interface InkController {
  /** 和紙を真っさらに戻す（手で描くモードでは取り消せる） */
  clear(): void;
  /** 手で描いた一筆を取り消す。戻せたら true */
  undo(): Promise<boolean>;
  /** 和紙を消してから、いままで手で描いた筆運びの記録。手で描いていなければ null */
  drawing(): HandDrawing | null;
  /** 保存した手描きの絵を和紙に描き直し、その続きから記録する */
  loadDrawing(drawing: HandDrawing): void;
  /** 和紙と墨を合成した現在の画像 */
  snapshot(): HTMLCanvasElement | null;
  /** 一覧用の小さな見本画像（JPEG の data URL） */
  thumbnail(): string | null;
}

/** auto: 筆が即興で自動に描く（展示）。hand: ドラッグで自分が筆を動かす */
export type BrushMode = "auto" | "hand";

/** 手で描く時の道具。brush: 筆で描く。eraser: 消しゴムで墨を消す */
export type HandTool = "brush" | "eraser";

export interface InkJazzInstallationProps {
  /** 筆の設定。省略時は初期の筆 */
  settings?: BrushSettings;
  /** 音を鳴らすか（既定 true） */
  audio?: boolean;
  /** カーソルを表示するか（既定 false。展示では隠す） */
  showCursor?: boolean;
  /** 筆の動かし方（既定 auto） */
  mode?: BrushMode;
  /** 手で描く時の道具（既定 brush） */
  tool?: HandTool;
  /** 消しゴムの大きさと縁のぼかし */
  eraser?: EraserOptions;
  /** 取り消せる筆の数が変わった時に呼ばれる */
  onUndoCountChange?: (count: number) => void;
  /** 手で描いた筆運びの記録が変わった時（一筆描いた・戻した・消した）に呼ばれる */
  onDrawingChange?: () => void;
  /**
   * 開いた時に和紙へ描き直す、保存した手描きの絵。drawingKey ごとに一度だけ描く
   * （和紙を作り直した時は、作り直した和紙に描き直す）
   */
  initialDrawing?: HandDrawing | null;
  drawingKey?: string | null;
  controllerRef?: RefObject<InkController | null>;
}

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
  settings: BrushSettings;
  mode: BrushMode;
  tool: HandTool;
  eraser: EraserOptions;
  /** スケッチが公開する操作。setup 後に入る */
  clear: (() => void) | null;
  hand: HandInput | null;
  /** 一筆戻す履歴。和紙を消した操作には、消す前の手描きの記録を添える */
  history: CanvasHistory<UndoMeta> | null;
  onUndoCount: ((count: number) => void) | null;
  onDrawingChange: (() => void) | null;
  inkCanvas: HTMLCanvasElement | null;
  /** 手で描いた筆運びの記録 */
  recorder: HandRecorder;
  /** 描き直す手描きの絵。スケッチの準備ができ次第、和紙に描く */
  pendingReplay: HandDrawing | null;
  /** 描き直しを受け付けた initialDrawing の drawingKey */
  replayedKey: string | null;
  /** スケッチ側の後始末（タイマ等）。アンマウント時に呼ぶ */
  cleanups: (() => void)[];
}

/** 手で描く時の入力。座標は CSS px、時刻は ms */
interface HandInput {
  down(x: number, y: number, t: number, pressure: number | null): void;
  move(x: number, y: number, t: number, pressure: number | null): void;
  up(t: number): void;
}

/** 戻す操作の種類。和紙を消した時は、消す前の記録（何も描いていなければ null）を覚えておく */
type UndoMeta = { cleared: HandDrawing | null };

/** 取り消せる筆の数 */
const UNDO_LIMIT = 20;

const createSketch =
  (shared: Shared, paper: HTMLCanvasElement) =>
  (p: p5): void => {
    let canvasEl: HTMLCanvasElement;
    let ink: ReturnType<typeof createInkRenderer>;
    let auto: AutoBrush;
    let coverage: ReturnType<typeof createCoverageMonitor>;
    const noise = createNoise(seededRandom(INK_NOISE_SEED));

    let lastMs = 0;
    let clockS = 0;
    let audioLevel = 0;
    let audioAcc = 0;
    let paperColor = "";

    const layoutPaper = () => {
      paperColor = shared.settings.paperColor;
      paintPaper(paper, p.windowWidth, p.windowHeight, paperColor);
    };

    // リサイズ中や色の調整中は和紙を CSS で伸ばしたままにして、落ち着いてから一度だけ漉き直す
    let paperTimer: ReturnType<typeof setTimeout> | undefined;
    const schedulePaper = (delay: number) => {
      clearTimeout(paperTimer);
      paperTimer = setTimeout(layoutPaper, delay);
    };
    shared.cleanups.push(() => clearTimeout(paperTimer));

    /* ── 手で描く ── */
    let hand: HandBrush;
    let eraser: Eraser;
    const handInput: HandInput = {
      down(x, y, t, pressure) {
        // 記録の上限に達したら描かない（描いた一筆が記録に残らず、和紙と記録がずれるため）
        if (!shared.recorder.canBegin()) return;
        shared.history?.push();
        if (shared.tool === "eraser") {
          eraser.down(x, y, shared.eraser);
          shared.recorder.beginErase(shared.eraser, x, y, t);
          return;
        }
        const seed = Math.floor(Math.random() * 2 ** 31);
        hand.down(x, y, t, pressure, seed);
        shared.recorder.begin(shared.settings, seed, x, y, t, pressure, audioLevel);
      },
      move(x, y, t, pressure) {
        if (eraser.active) {
          eraser.move(x, y);
          shared.recorder.point(x, y, t, null, 0);
          return;
        }
        if (!hand.active) return;
        hand.move(x, y, t, pressure);
        shared.recorder.point(x, y, t, pressure, audioLevel);
      },
      up(t) {
        if (eraser.active) eraser.up();
        else if (hand.active) hand.up();
        else return;
        shared.recorder.end(t);
        shared.onDrawingChange?.();
      },
    };

    /** 再生中だけ、描画処理が読む設定を記録した筆に替える */
    let override: BrushSettings | null = null;

    /** 保存した手描きの絵を、和紙の上に一気に描き直す */
    const replay = (drawing: HandDrawing) => {
      const player = createHandPlayer({
        drawing,
        renderer: ink,
        onBrush: (b) => {
          override = b;
        },
      });
      player.finish();
      override = null;
      shared.recorder.load(drawing);
    };

    p.setup = () => {
      const renderer = p.createCanvas(p.windowWidth, p.windowHeight);
      // p5 v2 は createCanvas で密度を既定値に戻すため、生成後に上限 2 を設定する
      p.pixelDensity(Math.min(window.devicePixelRatio || 1, 2));
      canvasEl = renderer.elt as HTMLCanvasElement;
      canvasEl.style.display = "block";
      const ctx = canvasEl.getContext("2d");
      if (!ctx) throw new Error("Canvas2D is unavailable");
      ink = createInkRenderer({ ctx, noise, settings: () => override ?? shared.settings });
      ink.scale = Math.min(p.windowWidth, p.windowHeight) / 900;
      ink.clear();
      auto = createAutoBrush({
        renderer: ink,
        noise,
        settings: () => shared.settings,
        size: () => ({ width: p.windowWidth, height: p.windowHeight }),
      });
      coverage = createCoverageMonitor(canvasEl);
      hand = createHandBrush({ renderer: ink, settings: () => shared.settings, audioLevel: () => audioLevel });
      eraser = createEraser(ink);
      shared.recorder.size(p.windowWidth, p.windowHeight);
      layoutPaper();
      shared.inkCanvas = canvasEl;
      shared.hand = handInput;
      shared.history = createCanvasHistory<UndoMeta>(canvasEl, UNDO_LIMIT, (n) => shared.onUndoCount?.(n));
      shared.clear = () => {
        // 手で描いている時は、和紙を消す操作も一筆戻すで取り消せる。消す前の記録も一緒に覚えておく
        if (shared.mode === "hand") shared.history?.push({ cleared: shared.recorder.get() });
        ink.clear();
        auto.reset(0.6);
        shared.recorder.clear();
        shared.onDrawingChange?.();
      };
      auto.pause(1.2); // 最初の一筆まで少しだけ間を置く
      lastMs = performance.now();
    };

    p.draw = () => {
      const now = performance.now();
      // タブ復帰時などの大きな飛びは抑える
      const dtMs = Math.min(50, Math.max(0, now - lastMs));
      lastMs = now;
      const dt = dtMs / 1000;
      clockS += dt;
      const s = shared.settings;

      if (shared.pendingReplay && !hand.active) {
        replay(shared.pendingReplay);
        shared.pendingReplay = null;
      }

      if (s.paperColor !== paperColor) {
        paperColor = s.paperColor;
        schedulePaper(150);
      }

      shared.presence = stepPresence(shared.presence, dt, s);
      const stillness = stillnessOf(shared.presence);

      // 音: 10Hz 程度で反映。鳴っていなければノイズで「呼吸」させる
      audioAcc += dtMs;
      if (audioAcc >= 100) {
        audioAcc = 0;
        shared.audio?.apply(stillness);
      }
      const measured = shared.audio?.level() ?? null;
      const targetLevel = measured ?? 0.3 + 0.35 * noise(clockS * 0.8, 77);
      audioLevel += (targetLevel - audioLevel) * follow(dt, 0.12);

      if (shared.mode === "hand") {
        // 手で描いている間は線を薄れさせない（保存や書き出しで描き直す絵と同じに保つ）。
        // 自動で描く展示に戻すと、また時間とともに和紙へ沈んでいく。
        // 自動の筆は休ませておき、戻した時は間を置いてから描き始める
        auto.pause(1);
        hand.idle(dt, now);
        return;
      }
      ink.fade(dtMs);
      const regulation = coverage.sample(dtMs, s.coverageTarget);
      if (regulation) auto.setRegulation(regulation);
      auto.step(dt, { clock: clockS, stillness, audioLevel });
    };

    p.windowResized = () => {
      // resizeCanvas は内容を消すので、墨の跡を退避して戻す
      const keep = document.createElement("canvas");
      keep.width = canvasEl.width;
      keep.height = canvasEl.height;
      keep.getContext("2d")?.drawImage(canvasEl, 0, 0);
      p.resizeCanvas(p.windowWidth, p.windowHeight);
      ink.clear();
      const ctx = canvasEl.getContext("2d");
      ctx?.save();
      ctx?.setTransform(1, 0, 0, 1, 0, 0);
      ctx?.drawImage(keep, 0, 0);
      ctx?.restore();
      ink.scale = Math.min(p.windowWidth, p.windowHeight) / 900;
      // 大きさが変わると以前の状態は合わないので、取り消しの履歴は捨てる
      shared.history?.reset();
      shared.recorder.size(p.windowWidth, p.windowHeight);
      schedulePaper(250);
      auto.fit(p.windowWidth, p.windowHeight);
    };
  };

/* ───────────────────────────── コンポーネント ───────────────────────────── */

export default function InkJazzInstallation({
  settings,
  audio = true,
  showCursor = false,
  mode = "auto",
  tool = "brush",
  eraser = DEFAULT_ERASER,
  onUndoCountChange,
  onDrawingChange,
  initialDrawing,
  drawingKey,
  controllerRef,
}: InkJazzInstallationProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const paperRef = useRef<HTMLCanvasElement>(null);
  const sharedRef = useRef<Shared | null>(null);
  const eraserCursorRef = useRef<HTMLDivElement>(null);
  const showEraser = mode === "hand" && tool === "eraser";

  useEffect(() => {
    if (!sharedRef.current) return;
    sharedRef.current.tool = tool;
    sharedRef.current.eraser = eraser;
  }, [tool, eraser]);

  // 設定の変更はスケッチを作り直さずに、次のフレームから反映する
  useEffect(() => {
    if (sharedRef.current) sharedRef.current.settings = settings ?? DEFAULT_SETTINGS;
  }, [settings]);

  useEffect(() => {
    if (sharedRef.current) {
      sharedRef.current.mode = mode;
      // 自動の筆が描き足した後に戻すと、その線まで消えてしまうので履歴を捨てる
      if (mode === "auto") {
        sharedRef.current.hand?.up(performance.now());
        sharedRef.current.history?.reset();
      }
    }
  }, [mode]);

  useEffect(() => {
    if (sharedRef.current) sharedRef.current.onUndoCount = onUndoCountChange ?? null;
  }, [onUndoCountChange]);

  useEffect(() => {
    if (sharedRef.current) sharedRef.current.onDrawingChange = onDrawingChange ?? null;
  }, [onDrawingChange]);

  // 保存した手描きの絵は、和紙ができてから描き直す。和紙を作る effect もこの値を読む
  const initialRef = useRef<{ key: string | null; drawing: HandDrawing | null }>({ key: null, drawing: null });
  useEffect(() => {
    initialRef.current = { key: drawingKey ?? null, drawing: initialDrawing ?? null };
    const shared = sharedRef.current;
    if (!shared || !drawingKey || !initialDrawing || shared.replayedKey === drawingKey) return;
    shared.replayedKey = drawingKey;
    shared.pendingReplay = initialDrawing;
  }, [drawingKey, initialDrawing]);

  useEffect(() => {
    if (!controllerRef) return;
    controllerRef.current = {
      clear: () => sharedRef.current?.clear?.(),
      undo: async () => {
        const shared = sharedRef.current;
        const undone = (await shared?.history?.undo()) ?? null;
        if (!shared || !undone) return false;
        // 和紙を戻せた時だけ、記録も同じだけ戻す。一筆なら最後の一筆を除き、和紙を消した操作なら消す前の記録に戻す
        if (undone.meta) {
          if (undone.meta.cleared) shared.recorder.load(undone.meta.cleared);
          else shared.recorder.clear();
        } else {
          shared.recorder.pop();
        }
        shared.onDrawingChange?.();
        return true;
      },
      drawing: () => sharedRef.current?.recorder.get() ?? null,
      loadDrawing: (drawing) => {
        if (sharedRef.current) sharedRef.current.pendingReplay = drawing;
      },
      snapshot: () => {
        const ink = sharedRef.current?.inkCanvas;
        const paper = paperRef.current;
        return ink && paper ? composeImage(ink, paper) : null;
      },
      thumbnail: () => {
        const ink = sharedRef.current?.inkCanvas;
        const paper = paperRef.current;
        return ink && paper ? thumbnailOf(ink, paper) : null;
      },
    };
    return () => {
      controllerRef.current = null;
    };
  }, [controllerRef]);

  useEffect(() => {
    const host = hostRef.current;
    const paper = paperRef.current;
    if (!host || !paper) return;

    let disposed = false;
    let instance: p5 | null = null;
    let audioCtx: AudioContext | null = null;
    const shared: Shared = {
      presence: createPresence(),
      audio: null,
      settings: settings ?? DEFAULT_SETTINGS,
      mode,
      tool,
      eraser,
      clear: null,
      hand: null,
      history: null,
      onUndoCount: onUndoCountChange ?? null,
      onDrawingChange: onDrawingChange ?? null,
      inkCanvas: null,
      recorder: createHandRecorder(),
      // 作り直した和紙にも、保存した手描きの絵を描き直す
      pendingReplay: initialRef.current.drawing,
      replayedKey: initialRef.current.drawing ? initialRef.current.key : null,
      cleanups: [],
    };
    sharedRef.current = shared;
    let last: { x: number; y: number } | null = null;

    // 気配: ポインタの移動量を画面対角で正規化して積む
    const onMove = (e: PointerEvent) => {
      // 手で描いている時のポインタは筆そのものなので、気配には数えない
      if (shared.mode === "hand") {
        last = null;
        return;
      }
      if (e.target instanceof Element && e.target.closest(`[${IGNORE_PRESENCE_ATTR}]`)) {
        last = null;
        return;
      }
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

    // 手で描く: 和紙の上でのドラッグを筆の動きとして渡す。ペン以外は筆圧なし
    const penPressure = (e: PointerEvent) => (e.pointerType === "pen" ? e.pressure : null);
    // 指が 2 本触れても、最初に置いた 1 本だけを筆として扱う
    let drawingPointer: number | null = null;
    const onHandDown = (e: PointerEvent) => {
      if (shared.mode !== "hand" || e.button !== 0 || drawingPointer !== null) return;
      e.preventDefault();
      drawingPointer = e.pointerId;
      host.setPointerCapture(e.pointerId);
      shared.hand?.down(e.clientX, e.clientY, e.timeStamp, penPressure(e));
    };
    // 消しゴムの時は、ポインタの位置に消える範囲を丸で示す
    const onCursorMove = (e: PointerEvent) => {
      const el = eraserCursorRef.current;
      if (!el) return;
      el.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
      el.style.opacity = "1";
    };
    const onCursorLeave = () => {
      if (eraserCursorRef.current) eraserCursorRef.current.style.opacity = "0";
    };
    host.addEventListener("pointermove", onCursorMove);
    host.addEventListener("pointerleave", onCursorLeave);
    shared.cleanups.push(() => {
      host.removeEventListener("pointermove", onCursorMove);
      host.removeEventListener("pointerleave", onCursorLeave);
    });

    const onHandMove = (e: PointerEvent) => {
      if (shared.mode !== "hand" || e.pointerId !== drawingPointer) return;
      // 高速に動かした時の取りこぼしを防ぐため、まとめられたイベントも一つずつ渡す
      const events = e.getCoalescedEvents?.() ?? [];
      for (const ev of events.length ? events : [e]) {
        shared.hand?.move(ev.clientX, ev.clientY, ev.timeStamp, penPressure(ev));
      }
    };
    const onHandUp = (e: PointerEvent) => {
      if (e.pointerId !== drawingPointer) return;
      drawingPointer = null;
      shared.hand?.up(e.timeStamp);
    };
    host.addEventListener("pointerdown", onHandDown);
    host.addEventListener("pointermove", onHandMove);
    host.addEventListener("pointerup", onHandUp);
    host.addEventListener("pointercancel", onHandUp);

    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    if (audio) for (const g of gestures) window.addEventListener(g, onGesture);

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
      host.removeEventListener("pointerdown", onHandDown);
      host.removeEventListener("pointermove", onHandMove);
      host.removeEventListener("pointerup", onHandUp);
      host.removeEventListener("pointercancel", onHandUp);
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
    // settings は上の effect で反映するので、ここでは初期値としてのみ使う
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audio]);

  return (
    <div
      aria-hidden
      style={{
        position: "fixed",
        inset: 0,
        overflow: "hidden",
        background: "#fff",
        cursor: showEraser ? "none" : mode === "hand" ? "crosshair" : showCursor ? "default" : "none",
        touchAction: "none",
        userSelect: "none",
        WebkitUserSelect: "none",
        // iOS の長押しメニューや拡大鏡を出さない
        WebkitTouchCallout: "none",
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
      {showEraser ? (
        <div
          ref={eraserCursorRef}
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: 0,
            height: 0,
            opacity: 0,
            pointerEvents: "none",
          }}
        >
          {/* 外の円が消える範囲、内の点線から内側が消し切れる範囲 */}
          <div
            style={{
              position: "absolute",
              left: -eraser.size / 2,
              top: -eraser.size / 2,
              width: eraser.size,
              height: eraser.size,
              borderRadius: "50%",
              border: "1px solid rgba(40,34,28,0.55)",
              boxShadow: "0 0 0 1px rgba(255,255,255,0.6)",
            }}
          />
          {eraser.softness > 0.05 ? (
            <div
              style={{
                position: "absolute",
                left: (-eraser.size * (1 - eraser.softness)) / 2,
                top: (-eraser.size * (1 - eraser.softness)) / 2,
                width: eraser.size * (1 - eraser.softness),
                height: eraser.size * (1 - eraser.softness),
                borderRadius: "50%",
                border: "1px dashed rgba(40,34,28,0.4)",
              }}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
