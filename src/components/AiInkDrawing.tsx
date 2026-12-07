"use client";

/**
 * AI に描かせる画面。題材を入れると Claude が筆の軌跡を考え、選んだ筆でその軌跡を実際になぞって描く。
 * 描き上がった後は、筆と消しゴムで加筆できる。絵は展示一覧に「AI の絵」として保存でき、
 * 画像（PNG）・p5.js・HTML・軌跡の JSON として書き出せる。
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ChangeEvent,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  AI_UNIT,
  artSize,
  createAdditionRenderer,
  createArtworkPlayer,
  type AiArt,
  type ArtworkPlayer,
} from "@/lib/ink/artwork";
import { DEFAULT_ERASER, ERASER_LIMITS, createEraser, sanitizeEraser, type Eraser, type EraserOptions } from "@/lib/ink/eraser";
import { createHandBrush, type HandBrush } from "@/lib/ink/handBrush";
import { createHandPlayer, createHandRecorder, parseHandDrawing } from "@/lib/ink/handDrawing";
import { createCanvasHistory, type CanvasHistory } from "@/lib/ink/history";
import { composeImage, thumbnailOf } from "@/lib/ink/renderer";
import { ASPECTS, DrawingSchema, LIMITS, isAspect, normalizeDrawing, type Aspect, type Drawing } from "@/lib/ink/strokes";
import {
  BRUSH_PRESETS,
  DEFAULT_SETTINGS,
  applyPreset,
  matchPreset,
  type BrushPreset,
  type BrushSettings,
} from "@/lib/ink/settings";
import { drawingSketch, safeFileName, sketchHtml } from "@/lib/ink/sketch/exportSketch";
import { commitWorks, readWorks, useWorks } from "@/lib/ink/useWorks";
import { NAME_MAX, createWork, findWork, uniqueName, updateWork, type WorksState } from "@/lib/ink/works";
import { downloadBlob, downloadText, stamp } from "@/lib/download";
import { IMAGE_ATTACH_LIMITS, blobToDataUrl, prepareImage, type PreparedImage } from "@/lib/attachments";
import { deleteAudio, getAudio, putAudio } from "@/lib/media";
import {
  MUSIC_LIMITS,
  analyzeSamples,
  decodeAudioFile,
  parseMusicAnalysis,
  withBpm,
  type MusicAnalysis,
} from "@/lib/ink/music";
import { isAutoplayBlocked, runPlayback } from "@/lib/ink/playback";
import { isTyping } from "@/lib/keyboard";
import styles from "./AiInkDrawing.module.css";

const EXAMPLES = ["円相", "風に揺れる竹", "遠い山並みと小舟", "早春の梅の枝", "跳ねる鯉"];

type Status = "idle" | "thinking" | "drawing" | "done" | "error";

/** 加筆では音が鳴らないので、筆圧の音の揺らぎは中ほどに固定する */
const ADD_AUDIO_LEVEL = 0.5;
/** 取り消せる加筆の数 */
const UNDO_LIMIT = 20;

/** 曲の区切りの強さを表す印（静か・中くらい・強い） */
const LEVEL_MARK = { quiet: "▁", medium: "▄", loud: "█" } as const;

/** 秒を「分:秒」にする */
const formatTime = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

/** 曲のファイルの拡張子（名前から、無ければ種類から） */
const musicExtension = (name: string, type: string) => {
  const m = /\.[a-z0-9]{2,5}$/i.exec(name);
  if (m) return m[0].toLowerCase();
  return type.includes("wav") ? ".wav" : type.includes("ogg") ? ".ogg" : type.includes("mp4") || type.includes("aac") ? ".m4a" : ".mp3";
};

/** 毛並みやにじみの乱数の種。描くたびに決め、書き出しにも渡すと同じ絵になる */
const newSeed = () => Math.floor(Math.random() * 2 ** 31);

/** 筆の選び方。筆の種類・おまかせ（選ぶたびに筆の種類から選ぶ）・保存した展示の筆 */
type BrushChoice = { kind: "preset"; id: string } | { kind: "random" } | { kind: "work"; id: string };

const presetSettings = (p: BrushPreset): BrushSettings => applyPreset({ ...DEFAULT_SETTINGS }, p);

/** 選び方から、描く筆を決める。おまかせは、いまの筆とは違う筆の種類を選ぶ */
const resolveBrush = (
  choice: BrushChoice,
  state: WorksState,
  current?: BrushSettings,
): { settings: BrushSettings; label: string } => {
  if (choice.kind === "work") {
    const w = findWork(state, choice.id);
    if (w) return { settings: w.settings, label: w.name };
  }
  if (choice.kind === "random") {
    const now = current ? matchPreset(current)?.id : undefined;
    const pool = BRUSH_PRESETS.filter((p) => p.id !== now);
    const p = pool[Math.floor(Math.random() * pool.length)] ?? BRUSH_PRESETS[0];
    return { settings: presetSettings(p), label: `${p.name}（おまかせ）` };
  }
  const p = BRUSH_PRESETS.find((b) => choice.kind === "preset" && b.id === choice.id) ?? BRUSH_PRESETS[0];
  return { settings: presetSettings(p), label: p.name };
};

/** 筆の選び方が同じか（ボタンの選択表示用） */
const sameChoice = (a: BrushChoice, b: BrushChoice) =>
  a.kind === b.kind && (a.kind === "random" || (a as { id: string }).id === (b as { id: string }).id);

export default function AiInkDrawing({
  initialBrushId,
  workId,
}: {
  initialBrushId: string | null;
  /** 保存した AI の絵を開いて、続きから加筆する */
  workId: string | null;
}) {
  const router = useRouter();
  const { state, ready } = useWorks();
  /** AI の絵の筆。null は未選択（エディタから渡された展示の筆、無ければ兼毫） */
  const [brushChoice, setBrushChoice] = useState<BrushChoice | null>(null);
  const choice: BrushChoice =
    brushChoice ??
    (findWork(state, initialBrushId) ? { kind: "work", id: initialBrushId as string } : { kind: "preset", id: "kengo" });

  const [prompt, setPrompt] = useState("");
  const [aspect, setAspect] = useState<Aspect>("landscape");
  /** 軌跡を考えてもらう AI */
  const [provider, setProvider] = useState<"claude" | "openai">("claude");
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AiArt | null>(null);
  const [progress, setProgress] = useState(0);
  /** 曲の自動再生をブラウザが止めた時、押して始めてもらう */
  const [needsTap, setNeedsTap] = useState(false);
  /** AI に頼んでからの経過秒数（考えている間だけ数える） */
  const [elapsed, setElapsed] = useState(0);
  /** いまの絵に、流せる曲のファイルがあるか */
  const [hasMusicAudio, setHasMusicAudio] = useState(false);

  /* ── 添付 ── */
  const [images, setImages] = useState<PreparedImage[]>([]);
  /** 添えた曲と、その解析 */
  const [music, setMusic] = useState<{ file: Blob; name: string; type: string; analysis: MusicAnalysis | null } | null>(
    null,
  );
  const [attachError, setAttachError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  /** 曲に合わせて描くか（曲を添えた時） */
  const [syncMusic, setSyncMusic] = useState(true);
  const attachInput = useRef<HTMLInputElement>(null);

  /* ── 加筆 ── */
  const [editing, setEditing] = useState(false);
  const [tool, setTool] = useState<"brush" | "eraser">("brush");
  const [eraser, setEraser] = useState<EraserOptions>(DEFAULT_ERASER);
  /** 加筆の筆の選び方。null は AI の絵と同じ筆 */
  const [addChoice, setAddChoice] = useState<BrushChoice | null>(null);
  const [addBrush, setAddBrush] = useState<{ settings: BrushSettings; label: string } | null>(null);
  const [undoCount, setUndoCount] = useState(0);
  const [hasAdditions, setHasAdditions] = useState(false);

  /* ── 保存 ── */
  /** 保存先の作品。開いた作品、または最初に保存した時に作った作品 */
  const [savedId, setSavedId] = useState<string | null>(workId);
  const [name, setName] = useState("");
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const inkRef = useRef<HTMLCanvasElement>(null);
  const paperRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<ArtworkPlayer | null>(null);
  /** 描いている様子を止める */
  const stopPlaybackRef = useRef<(() => void) | null>(null);
  /** 絵に合わせて流す曲 */
  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** いまの絵の曲のファイル（添えた曲、または保存した作品から読んだ曲） */
  const musicBlobRef = useRef<Blob | null>(null);
  const musicUrlRef = useRef<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const recorderRef = useRef(createHandRecorder());
  const historyRef = useRef<CanvasHistory | null>(null);
  const toolsRef = useRef<{ hand: HandBrush; eraser: Eraser } | null>(null);
  const addSettingsRef = useRef<BrushSettings>(DEFAULT_SETTINGS);
  const pointerRef = useRef<{ id: number; idle: number | null } | null>(null);
  /** 筆を置く直前の紙。離した時に、ここへ最後の一筆を描き直す */
  const beforeStrokeRef = useRef<HTMLCanvasElement | null>(null);

  const addSettings = addBrush?.settings ?? result?.settings ?? DEFAULT_SETTINGS;
  useEffect(() => {
    addSettingsRef.current = addSettings;
  }, [addSettings]);

  const notify = (text: string) => {
    setMessage(text);
    setTimeout(() => setMessage((m) => (m === text ? null : m)), 2400);
  };

  const stopLoop = () => {
    stopPlaybackRef.current?.();
    stopPlaybackRef.current = null;
    audioRef.current?.pause();
  };

  useEffect(
    () => () => {
      stopLoop();
      requestRef.current?.abort();
      if (musicUrlRef.current) URL.revokeObjectURL(musicUrlRef.current);
    },
    // 片付けは画面を離れる時に一度だけ
    [],
  );

  /**
   * 和紙を漉き直し、AI の絵を最初から描く。描き上がると、その上に加筆を同じ筆運びで描き直す。
   * instant なら、描く様子を見せずに一気に描き上げる
   */
  const play = (next: AiArt, options: { instant?: boolean } = {}) => {
    const ink = inkRef.current;
    const paper = paperRef.current;
    const ctx = ink?.getContext("2d");
    if (!ink || !paper || !ctx) return;
    stopLoop();
    setResult(next);

    const { width, height } = artSize(next.aspect);
    ink.width = width;
    ink.height = height;
    // 書き出したスケッチも同じ処理・同じ種で描くので、描き上がりは同じ絵になる
    const player = createArtworkPlayer({ ctx, paper, art: next, additions: recorderRef.current.get() });
    playerRef.current = player;

    // 加筆の道具は、描き直すたびに新しい紙の大きさで作り直す
    const renderer = createAdditionRenderer(ctx, width, height, () => addSettingsRef.current);
    toolsRef.current = {
      hand: createHandBrush({ renderer, settings: () => addSettingsRef.current, audioLevel: () => ADD_AUDIO_LEVEL }),
      eraser: createEraser(renderer),
    };
    historyRef.current = createCanvasHistory(ink, UNDO_LIMIT, setUndoCount);
    setUndoCount(0);
    setHasAdditions(!!recorderRef.current.get());

    if (options.instant) {
      player.finish();
      setProgress(1);
      setStatus("done");
      setNeedsTap(false);
      return;
    }
    setStatus("drawing");
    setProgress(0);

    const audio = next.music ? musicAudio() : null;
    const start = () =>
      (stopPlaybackRef.current = runPlayback({
        player,
        audio,
        onProgress: setProgress,
        onDone: () => {
          stopPlaybackRef.current = null;
          setStatus("done");
        },
      }));
    if (!audio) {
      start();
      return;
    }
    // 曲と一緒に描き始める。ブラウザが自動再生を止めたら、押して始めてもらう
    audio
      .play()
      .then(() => {
        // 再生が始まるまでに別の再生に切り替わっていたら、この再生は使わない
        if (audioRef.current !== audio || playerRef.current !== player) return;
        setNeedsTap(false);
        start();
      })
      .catch((err: unknown) => {
        // 自動再生を止められた時だけ、押して始めてもらう（別の再生に切り替えて中断した時は何もしない）
        if (isAutoplayBlocked(err) && audioRef.current === audio) setNeedsTap(true);
      });
  };

  /** いまの絵の曲を流す audio 要素。曲が無ければ null */
  const musicAudio = (): HTMLAudioElement | null => {
    const blob = musicBlobRef.current;
    if (!blob) return null;
    if (!musicUrlRef.current) musicUrlRef.current = URL.createObjectURL(blob);
    // 流すたびに作り直す（前の再生は止める）
    audioRef.current?.pause();
    const audio = new Audio(musicUrlRef.current);
    audioRef.current = audio;
    return audio;
  };

  /** 絵の曲を差し替える（新しい絵・保存した作品を開いた時） */
  const setMusicBlob = (blob: Blob | null) => {
    if (musicUrlRef.current) URL.revokeObjectURL(musicUrlRef.current);
    musicUrlRef.current = null;
    musicBlobRef.current = blob;
    setHasMusicAudio(!!blob);
  };

  /** 新しい絵を描き始める。前の絵の加筆と保存先は引き継がない */
  const startNew = (next: AiArt, musicBlob: Blob | null = null) => {
    stopLoop();
    setMusicBlob(next.music ? musicBlob : null);
    recorderRef.current.clear();
    setAddChoice(null);
    setAddBrush(null);
    setEditing(false);
    setSavedId(null);
    setName(next.drawing.title);
    setDirty(true);
    if (workId) router.replace("/ai");
    play(next);
  };

  // 保存した AI の絵を開いたら、描き上がった状態で表示して加筆を続けられるようにする
  const loadedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || !workId || loadedRef.current === workId) return;
    const work = findWork(state, workId);
    if (!work || work.kind !== "ai" || !work.ai) return;
    const saved = work.ai;
    let cancelled = false;
    // 和紙の準備ができてから描く（effect の中で直接 state を変えない）
    const frame = requestAnimationFrame(async () => {
      // 曲に合わせた絵なら、保存した曲を読んでおく（「もう一度描く」で曲と一緒に描く）
      const audio = saved.music ? await getAudio(work.id) : null;
      // 読み込みの途中で作品一覧が変わると、この読み込みは打ち切って次の読み込みに任せる。
      // 読み込み済みの印は描き終えてから付ける（先に付けると、打ち切った後に誰も描かなくなる）
      if (cancelled) return;
      loadedRef.current = workId;
      setMusicBlob(audio?.blob ?? null);
      const art: AiArt = { ...saved, settings: work.settings };
      if (work.drawing) recorderRef.current.load(work.drawing);
      else recorderRef.current.clear();
      setName(work.name);
      setPrompt(art.prompt);
      setAspect(art.aspect);
      setDirty(false);
      play(art, { instant: true });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
    // play は描画のたびに作り直されるが、読み込みは作品ごとに一度だけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, workId, state]);

  const missing = ready && workId !== null && findWork(state, workId)?.kind !== "ai";

  // 保存していない変更がある時は、画面を離れる前に確認する
  useEffect(() => {
    if (!dirty || !result) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty, result]);

  const confirmLeave = (e: { preventDefault(): void }) => {
    if (dirty && result && !window.confirm("保存していない変更があります。破棄して移動しますか？")) e.preventDefault();
  };

  /* ── 添付 ── */
  const analyzing = !!music && !music.analysis;

  /** 画像と曲を添える。画像は縮めて見本を作り、曲は解析する */
  const attach = async (files: FileList | File[]) => {
    setAttachError(null);
    for (const file of Array.from(files)) {
      if (file.type.startsWith("image/")) {
        if (file.size > IMAGE_ATTACH_LIMITS.fileBytes) {
          setAttachError(`「${file.name}」は大きすぎます`);
          continue;
        }
        try {
          const img = await prepareImage(file);
          setImages((list) => (list.length >= IMAGE_ATTACH_LIMITS.count ? list : [...list, img]));
        } catch {
          setAttachError(`「${file.name}」を画像として読めませんでした`);
        }
      } else if (file.type.startsWith("audio/") || /\.(mp3|m4a|aac|wav|ogg|flac)$/i.test(file.name)) {
        if (file.size > MUSIC_LIMITS.fileBytes) {
          setAttachError(`「${file.name}」は大きすぎます（40MB まで）`);
          continue;
        }
        const type = file.type || "audio/mpeg";
        setMusic({ file, name: file.name, type, analysis: null });
        try {
          const { samples, sampleRate } = await decodeAudioFile(file);
          if (samples.length / sampleRate > MUSIC_LIMITS.duration) throw new Error("too long");
          const analysis = analyzeSamples(samples, sampleRate);
          setMusic((m) => (m?.file === file ? { ...m, analysis } : m));
          setSyncMusic(true);
        } catch {
          setMusic((m) => (m?.file === file ? null : m));
          setAttachError(`「${file.name}」を曲として読めませんでした（20 分まで）`);
        }
      } else {
        setAttachError(`「${file.name}」は添えられません。画像か曲を選んでください`);
      }
    }
  };

  /** テンポを自分で直す（検出がずれた時） */
  const changeBpm = (bpm: number) =>
    setMusic((m) => (m?.analysis && Number.isFinite(bpm) ? { ...m, analysis: withBpm(m.analysis, bpm) } : m));

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = prompt.trim();
    const useMusic = !!music?.analysis && syncMusic;
    if ((!text && images.length === 0 && !useMusic) || status === "thinking" || analyzing) return;
    // おまかせなら、ここで筆を決める（AI に伝える線幅もこの筆に合わせる）
    const brush = resolveBrush(choice, state, result?.settings);
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setStatus("thinking");
    setElapsed(0);
    setError(null);
    try {
      const res = await fetch("/api/draw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: text,
          aspect,
          provider,
          minWidth: brush.settings.minWidth,
          maxWidth: brush.settings.maxWidth,
          images: images.map(({ media_type, data }) => ({ media_type, data })),
          music: useMusic ? music?.analysis : undefined,
        }),
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => ({}))) as {
        drawing?: Drawing;
        aspect?: string;
        model?: string;
        error?: string;
      };
      if (!res.ok || !data.drawing) throw new Error(data.error ?? `通信に失敗しました（${res.status}）`);
      const drawingAspect = isAspect(data.aspect) ? data.aspect : aspect;
      startNew(
        {
          drawing: data.drawing,
          aspect: drawingAspect,
          seed: newSeed(),
          settings: brush.settings,
          brushLabel: brush.label,
          prompt: text,
          model: data.model,
          music:
            useMusic && music?.analysis ? { name: music.name, type: music.type, analysis: music.analysis } : null,
        },
        useMusic ? (music?.file ?? null) : null,
      );
    } catch (err) {
      if (controller.signal.aborted) return;
      setStatus("error");
      setError(err instanceof Error ? err.message : "描けませんでした");
    }
  };

  /** AI に頼むのをやめる。サーバー側も AI への呼び出しを止める */
  const cancelRequest = () => {
    requestRef.current?.abort();
    requestRef.current = null;
    setStatus(result ? "done" : "idle");
  };

  // 考えている間は経過時間を見せる（筆数が多いと数分かかるので、止まっていないことが分かるように）
  useEffect(() => {
    if (status !== "thinking") return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [status]);

  /**
   * 筆を選ぶ。加筆中は、次に描き足す筆を替える。
   * それ以外は AI の絵をその筆で最初から描き直し、加筆はその上に描き直して残す
   */
  const chooseBrush = (next: BrushChoice) => {
    if (editing && result) {
      setAddChoice(next);
      setAddBrush(resolveBrush(next, state, addSettings));
      return;
    }
    setBrushChoice(next);
    if (!result || status === "thinking") return;
    const brush = resolveBrush(next, state, result.settings);
    setDirty(true);
    play({ ...result, settings: brush.settings, brushLabel: brush.label });
  };

  /* ── 加筆の入力 ── */
  /** 画面上の位置を紙の画素の座標にする。k は画面 1px あたりの紙の画素数 */
  const toPaper = (e: { clientX: number; clientY: number }) => {
    const ink = inkRef.current;
    const rect = ink?.getBoundingClientRect();
    if (!ink || !rect || rect.width === 0) return { x: 0, y: 0, k: 1 };
    const k = ink.width / rect.width;
    return { x: (e.clientX - rect.left) * k, y: (e.clientY - rect.top) * k, k };
  };

  const canDraw = editing && status === "done";

  const onStageDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const tools = toolsRef.current;
    if (!canDraw || !tools || e.button !== 0 || pointerRef.current) return;
    // 記録の上限に達したら描かない（描いた一筆が記録に残らず、離した時の描き直しや一筆戻すがずれるため）
    if (!recorderRef.current.canBegin()) {
      notify("これ以上は加筆を記録できません");
      return;
    }
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const { x, y, k } = toPaper(e);
    historyRef.current?.push();
    const ink = inkRef.current;
    if (ink) {
      const before = beforeStrokeRef.current ?? document.createElement("canvas");
      before.width = ink.width;
      before.height = ink.height;
      before.getContext("2d")?.drawImage(ink, 0, 0);
      beforeStrokeRef.current = before;
    }
    const t = e.timeStamp;
    if (tool === "eraser") {
      // 消しゴムの大きさは画面の px で選ぶので、紙の画素に直して記録する
      const opt = { size: eraser.size * k, softness: eraser.softness };
      tools.eraser.down(x, y, opt);
      recorderRef.current.beginErase(opt, x, y, t);
      pointerRef.current = { id: e.pointerId, idle: null };
      return;
    }
    const seed = newSeed();
    const pressure = e.pointerType === "pen" ? e.pressure : null;
    tools.hand.down(x, y, t, pressure, seed);
    recorderRef.current.begin(addSettingsRef.current, seed, x, y, t, pressure, ADD_AUDIO_LEVEL);
    // 押さえたまま止めている間も、墨がにじみ広がるように毎フレーム進める
    let last = e.timeStamp;
    const idle = (now: number) => {
      tools.hand.idle(Math.min(0.05, Math.max(0, now - last) / 1000), now);
      last = now;
      if (pointerRef.current) pointerRef.current.idle = requestAnimationFrame(idle);
    };
    pointerRef.current = { id: e.pointerId, idle: requestAnimationFrame(idle) };
  };

  const onStageMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    // 消しゴムの範囲を示す丸をポインタに付ける
    const cursor = cursorRef.current;
    const stage = stageRef.current?.getBoundingClientRect();
    if (cursor && stage) {
      cursor.style.transform = `translate(${e.clientX - stage.left}px, ${e.clientY - stage.top}px)`;
      cursor.style.opacity = "1";
    }
    const tools = toolsRef.current;
    if (!tools || pointerRef.current?.id !== e.pointerId) return;
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const ev of events.length ? events : [e.nativeEvent]) {
      const { x, y } = toPaper(ev);
      const pressure = ev.pointerType === "pen" ? ev.pressure : null;
      if (tool === "eraser") tools.eraser.move(x, y);
      else tools.hand.move(x, y, ev.timeStamp, pressure);
      recorderRef.current.point(x, y, ev.timeStamp, pressure, ADD_AUDIO_LEVEL);
    }
  };

  /**
   * 記録から紙全体を一気に描き直す。
   * 手で描いている間の線は、実際のポインタの時刻で描いた下書き。離したら、書き出しや詳細ページと
   * 同じ再生の処理で描き直すので、画面の絵・保存する画像・書き出したスケッチが必ず同じになる
   */
  const settle = () => {
    const ink = inkRef.current;
    const ctx = ink?.getContext("2d");
    const before = beforeStrokeRef.current;
    const drawing = recorderRef.current.get();
    const last = drawing?.strokes[drawing.strokes.length - 1];
    if (!ink || !ctx || !before || !drawing || !last) return;
    // 筆画はそれぞれ独立に描かれるので、筆を置く前の紙に最後の一筆だけを描き直せば、全体を描き直したのと同じになる
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(before, 0, 0);
    ctx.restore();
    let brush = addSettingsRef.current;
    const renderer = createAdditionRenderer(ctx, ink.width, ink.height, () => brush);
    createHandPlayer({
      drawing: { ...drawing, strokes: [last] },
      renderer,
      onBrush: (b) => {
        brush = b;
      },
    }).finish();
  };

  const onStageUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const tools = toolsRef.current;
    const p = pointerRef.current;
    if (!tools || !p || p.id !== e.pointerId) return;
    if (p.idle !== null) cancelAnimationFrame(p.idle);
    pointerRef.current = null;
    if (tools.eraser.active) tools.eraser.up();
    else tools.hand.up();
    recorderRef.current.end(e.timeStamp);
    settle();
    setHasAdditions(!!recorderRef.current.get());
    setDirty(true);
  };

  const undo = async () => {
    if (await historyRef.current?.undo()) {
      recorderRef.current.pop();
      setHasAdditions(!!recorderRef.current.get());
      setDirty(true);
    }
  };

  /** 加筆をすべて消し、AI の絵だけに戻す */
  const clearAdditions = () => {
    if (!result) return;
    recorderRef.current.clear();
    setDirty(true);
    play(result, { instant: true });
  };

  // 加筆中は Cmd/Ctrl + Z で一筆戻す
  const undoRef = useRef(undo);
  useEffect(() => {
    undoRef.current = undo;
  });
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
        // 題材や名前を入力している時は、文字の取り消しに任せる
        if (isTyping(e.target)) return;
        e.preventDefault();
        void undoRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing]);

  /* ── 保存・書き出し ── */
  const failed = () => notify("保存できませんでした。ブラウザの保存領域がいっぱいの可能性があります");

  const save = () => {
    const ink = inkRef.current;
    const paper = paperRef.current;
    if (!result || !ink || !paper || status !== "done") return;
    // 別タブでの変更を消さないよう、保存の直前に最新の一覧を読み直す
    const latest = readWorks();
    const { settings, ...art } = result;
    const input = {
      name: name.trim() || result.drawing.title || "無題の絵",
      settings,
      thumbnail: thumbnailOf(ink, paper),
      drawing: recorderRef.current.get(),
      ai: art,
    };
    /** 曲に合わせた絵なら、曲のファイルも作品の id で保存する */
    const storeMusic = async (id: string) => {
      if (!result.music) return void deleteAudio(id);
      const blob = musicBlobRef.current;
      if (!blob) return;
      const ok = await putAudio(id, { blob, name: result.music.name, type: result.music.type });
      if (!ok) notify("絵は保存しましたが、曲は保存できませんでした。ブラウザの保存領域を確認してください");
    };
    const target = savedId ? findWork(latest, savedId) : null;
    if (target) {
      if (!commitWorks(updateWork(latest, target.id, input))) return failed();
      void storeMusic(target.id);
      setDirty(false);
      notify("保存しました");
      return;
    }
    const created = createWork(latest, { ...input, name: uniqueName(latest, input.name) });
    if (!commitWorks(created.state)) return failed();
    void storeMusic(created.work.id);
    // 和紙にはもう描いてあるので、新しいアドレスで開き直しても描き直さない
    loadedRef.current = created.work.id;
    setSavedId(created.work.id);
    setName(created.work.name);
    setDirty(false);
    notify("展示一覧に保存しました");
    router.replace(`/ai?id=${created.work.id}`);
  };

  const savePng = () => {
    const ink = inkRef.current;
    const paper = paperRef.current;
    if (!ink || !paper) return;
    const file = result ? safeFileName(name || result.drawing.title, "ink-ai") : `ink-ai-${stamp()}`;
    composeImage(ink, paper).toBlob((blob) => {
      if (blob) downloadBlob(blob, `${file}.png`);
    }, "image/png");
  };

  const saveStrokes = () => {
    if (!result) return;
    const { drawing, aspect: a, seed } = result;
    // 曲のファイルは入れず、名前と解析だけを残す（読み込む時に同じ曲を添えれば、曲と一緒に描ける）
    const json = { drawing, aspect: a, seed, prompt, additions: recorderRef.current.get(), music: result.music ?? null };
    downloadBlob(
      new Blob([JSON.stringify(json, null, 2)], { type: "application/json" }),
      `ink-strokes-${stamp()}.json`,
    );
  };

  /** 画面の絵（AI の絵と加筆）を、同じ筆・同じ乱数の種で一筆ずつ描く p5.js のスケッチとして書き出す */
  const exportP5 = async (format: "js" | "html") => {
    if (!result) return;
    const title = name || result.drawing.title;
    const file = safeFileName(title, "ink-ai");
    const blob = result.music ? musicBlobRef.current : null;
    // 曲のファイル名。sketch.js の隣にこの名前で置く
    const musicFile = result.music ? `${file}${musicExtension(result.music.name, result.music.type)}` : null;
    const sketch = drawingSketch({
      drawing: result.drawing,
      aspect: result.aspect,
      settings: result.settings,
      unit: AI_UNIT,
      seed: result.seed,
      additions: recorderRef.current.get(),
      music: result.music && musicFile ? { file: musicFile, analysis: result.music.analysis } : null,
    });
    if (format === "js") {
      downloadText(sketch, `${file}-sketch.js`, "text/javascript");
      if (blob && musicFile) {
        // 曲も一緒に保存する（p5.js Web Editor では sketch.js と同じ所にアップロードする）
        setTimeout(() => downloadBlob(blob, musicFile), 400);
        notify(`sketch.js と曲（${musicFile}）を保存しました。2 つを同じ所に置いてください`);
      }
      return;
    }
    // HTML は曲を埋め込んで、1 つのファイルで曲と一緒に開けるようにする
    const musicSrc = blob ? await blobToDataUrl(blob) : null;
    downloadText(sketchHtml(title, sketch, { musicSrc }), `${file}.html`, "text/html");
  };

  const loadStrokes = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const json = JSON.parse(await file.text()) as {
        drawing?: unknown;
        aspect?: unknown;
        prompt?: unknown;
        seed?: unknown;
        additions?: unknown;
        music?: { name?: unknown; type?: unknown; analysis?: unknown } | null;
      };
      const drawingAspect = isAspect(json.aspect) ? json.aspect : "landscape";
      const drawing = normalizeDrawing(DrawingSchema.parse(json.drawing), drawingAspect);
      const text = typeof json.prompt === "string" ? json.prompt : "";
      const seed = typeof json.seed === "number" && Number.isFinite(json.seed) ? json.seed >>> 0 : newSeed();
      const brush = resolveBrush(choice, state, result?.settings);
      const additions = parseHandDrawing(json.additions);
      setPrompt(text);
      setAspect(drawingAspect);
      setError(null);
      // 曲に合わせた絵なら、解析を読み込む。いま同じ名前の曲を添えていれば、その曲と一緒に描く
      const analysis = parseMusicAnalysis(json.music?.analysis);
      const musicName = typeof json.music?.name === "string" ? json.music.name : "曲";
      const artMusic = analysis
        ? { name: musicName, type: typeof json.music?.type === "string" ? json.music.type : "audio/mpeg", analysis }
        : null;
      const next: AiArt = {
        drawing,
        aspect: drawingAspect,
        seed,
        settings: brush.settings,
        brushLabel: brush.label,
        prompt: text,
        music: artMusic,
      };
      startNew(next, artMusic && music?.name === musicName ? music.file : null);
      // 加筆も読み込み、AI の絵の上に描き直す
      if (additions) {
        recorderRef.current.load(additions);
        play(next);
      }
    } catch {
      setStatus("error");
      setError("軌跡の JSON を読み込めませんでした");
    }
  };

  const stageAspect = ASPECTS[result?.aspect ?? aspect];
  const busy = status === "thinking";
  const gridChoice: BrushChoice | null = editing ? addChoice : choice;
  const updateEraser = (patch: Partial<EraserOptions>) => setEraser((v) => sanitizeEraser({ ...v, ...patch }));
  const exhibits = state.works.filter((w) => w.kind === "exhibit");

  return (
    <main className={styles.root}>
      <aside className={styles.panel}>
        <header>
          <h1>AI に描かせる</h1>
          <p className={styles.lead}>
            題材を言葉で伝えると、AI が筆の通り道を考え、選んだ筆でなぞって描きます。描き上がった絵には加筆もできます。
          </p>
          {missing ? (
            <p className={styles.error}>この AI の絵は見つかりませんでした。削除された可能性があります。</p>
          ) : null}
        </header>

        <form onSubmit={submit} className={styles.form}>
          <label className={styles.label} htmlFor="prompt">
            題材
          </label>
          <textarea
            id="prompt"
            value={prompt}
            maxLength={LIMITS.promptChars}
            rows={3}
            placeholder="例: 霧の向こうに浮かぶ山と、一羽の鳥"
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit();
            }}
          />
          <div className={styles.examples}>
            {EXAMPLES.map((ex) => (
              <button key={ex} type="button" onClick={() => setPrompt(ex)}>
                {ex}
              </button>
            ))}
          </div>

          <div
            className={`${styles.attach} ${dragOver ? styles.attachOver : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              void attach(e.dataTransfer.files);
            }}
          >
            <div className={styles.attachHead}>
              <span>添付（画像・曲）</span>
              <button type="button" className={styles.linkButton} onClick={() => attachInput.current?.click()}>
                ファイルを選ぶ
              </button>
              <input
                ref={attachInput}
                type="file"
                accept="image/*,audio/*,.mp3,.m4a,.wav,.ogg"
                multiple
                hidden
                onChange={(e) => {
                  const files = e.target.files ? Array.from(e.target.files) : [];
                  e.target.value = "";
                  void attach(files);
                }}
              />
            </div>
            {images.length === 0 && !music ? (
              <p className={styles.attachHint}>
                ここに画像や曲をドロップできます。画像は構図の参考に、曲はテンポと構成に合わせて描きます。
              </p>
            ) : null}
            {images.length ? (
              <ul className={styles.thumbs}>
                {images.map((img) => (
                  <li key={img.id}>
                    {/* 縮めた data URL の見本なので next/image の最適化は使わない */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={img.preview} alt={img.name} />
                    <button
                      type="button"
                      aria-label={`${img.name}を外す`}
                      onClick={() => setImages((list) => list.filter((i) => i.id !== img.id))}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {music ? (
              <div className={styles.musicCard}>
                <div className={styles.musicHead}>
                  <span className={styles.musicName}>♪ {music.name}</span>
                  <button type="button" aria-label="曲を外す" onClick={() => setMusic(null)}>
                    ×
                  </button>
                </div>
                {music.analysis ? (
                  <>
                    <p className={styles.musicMeta}>
                      {formatTime(music.analysis.duration)} ・ {music.analysis.sections.length} つの区切り ・{" "}
                      {music.analysis.sections.map((s) => LEVEL_MARK[s.level]).join("")}
                    </p>
                    <label className={styles.bpm}>
                      テンポ
                      <input
                        type="number"
                        min={MUSIC_LIMITS.bpm.min}
                        max={MUSIC_LIMITS.bpm.max}
                        step={0.1}
                        value={music.analysis.bpm}
                        onChange={(e) => changeBpm(Number(e.target.value))}
                      />
                      BPM
                      <button type="button" onClick={() => changeBpm(music.analysis!.bpm / 2)} title="テンポを半分にする">
                        ÷2
                      </button>
                      <button type="button" onClick={() => changeBpm(music.analysis!.bpm * 2)} title="テンポを倍にする">
                        ×2
                      </button>
                    </label>
                    <label className={styles.check}>
                      <input type="checkbox" checked={syncMusic} onChange={(e) => setSyncMusic(e.target.checked)} />
                      曲に合わせて描く（構図と筆の順番を曲の構成に、描く速さと筆圧をテンポと強弱に合わせる）
                    </label>
                  </>
                ) : (
                  <p className={styles.musicMeta}>曲を解析しています…</p>
                )}
              </div>
            ) : null}
            {attachError ? <p className={styles.attachError}>{attachError}</p> : null}
          </div>

          <span className={styles.label}>紙の形</span>
          <div className={styles.aspects} role="radiogroup">
            {(Object.keys(ASPECTS) as Aspect[]).map((a) => (
              <label key={a} className={aspect === a ? styles.selected : undefined}>
                <input
                  type="radio"
                  name="aspect"
                  value={a}
                  checked={aspect === a}
                  onChange={() => setAspect(a)}
                />
                {ASPECTS[a].label}
              </label>
            ))}
          </div>

          <span className={styles.label}>{editing ? "加筆の筆" : "筆"}</span>
          <div className={styles.brushes} role="radiogroup" aria-label="筆の種類">
            {BRUSH_PRESETS.map((p) => {
              const on = !!gridChoice && sameChoice(gridChoice, { kind: "preset", id: p.id });
              return (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className={on ? styles.brushOn : undefined}
                  title={p.description}
                  onClick={() => chooseBrush({ kind: "preset", id: p.id })}
                >
                  <span className={styles.brushName}>{p.name}</span>
                  <span className={styles.brushReading}>{p.reading}</span>
                </button>
              );
            })}
            <button
              type="button"
              role="radio"
              aria-checked={gridChoice?.kind === "random"}
              className={gridChoice?.kind === "random" ? styles.brushOn : undefined}
              title="筆の種類から 1 本を選びます。もう一度押すと別の筆になります"
              onClick={() => chooseBrush({ kind: "random" })}
            >
              <span className={styles.brushName}>おまかせ</span>
              <span className={styles.brushReading}>ランダム</span>
            </button>
          </div>
          {exhibits.length > 0 ? (
            <select
              className={styles.select}
              aria-label="保存した展示の筆"
              value={gridChoice?.kind === "work" ? gridChoice.id : ""}
              onChange={(e) => {
                if (e.target.value) chooseBrush({ kind: "work", id: e.target.value });
              }}
            >
              <option value="">保存した展示の筆を使う…</option>
              {exhibits.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}（{matchPreset(w.settings)?.name ?? "調整した筆"}）
                </option>
              ))}
            </select>
          ) : null}
          <p className={styles.hint}>
            {editing
              ? `いまの加筆の筆: ${addBrush?.label ?? `${result?.brushLabel ?? ""}（AI の絵と同じ筆）`}`
              : "描いた後に筆を替えると、その筆で最初から描き直します。加筆はその上に描き直して残します。"}
          </p>

          <span className={styles.label}>描く AI</span>
          <div className={styles.aspects} role="radiogroup" aria-label="描く AI">
            {(
              [
                ["claude", "Claude"],
                ["openai", "OpenAI"],
              ] as const
            ).map(([value, label]) => (
              <label key={value} className={provider === value ? styles.selected : undefined}>
                <input
                  type="radio"
                  name="provider"
                  value={value}
                  checked={provider === value}
                  onChange={() => setProvider(value)}
                />
                {label}
              </label>
            ))}
          </div>

          <button
            type="submit"
            className={styles.primary}
            disabled={busy || analyzing || (!prompt.trim() && images.length === 0 && !(music?.analysis && syncMusic))}
          >
            {busy ? `構図を考えています… ${formatElapsed(elapsed)}` : analyzing ? "曲を解析しています…" : "描く"}
          </button>
          {busy ? (
            <div className={styles.thinking}>
              <span>{elapsed >= 60 ? "筆数が多い絵は、考えるのに数分かかることがあります" : "AI が筆の通り道を考えています"}</span>
              <button type="button" onClick={cancelRequest}>
                中止
              </button>
            </div>
          ) : null}
        </form>

        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}

        {result ? (
          <section className={styles.result}>
            <h2>{result.drawing.title}</h2>
            <p>{result.drawing.intent}</p>
            <p className={styles.meta}>
              {result.drawing.strokes.length} 筆 ・ 筆: {result.brushLabel}
              {result.model ? ` ・ AI: ${result.model}` : ""}
              {result.music ? ` ・ ♪ ${result.music.name}（${result.music.analysis.bpm} BPM）` : ""}
            </p>
            {needsTap && result.music ? (
              <button type="button" className={styles.tapToPlay} onClick={() => play(result)}>
                ▶ 曲と一緒に描く
              </button>
            ) : null}
            {status === "drawing" ? (
              <div className={styles.progress} aria-label="描画の進み具合">
                <span style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
            ) : null}
            <div className={styles.actions}>
              <button type="button" onClick={() => playerRef.current?.finish()} disabled={status !== "drawing"}>
                すぐ完成させる
              </button>
              <button type="button" onClick={() => play(result)} disabled={busy}>
                {result.music && hasMusicAudio ? "曲と一緒にもう一度" : "もう一度描く"}
              </button>
            </div>

            <div className={styles.block}>
              <button
                type="button"
                className={`${styles.editToggle} ${editing ? styles.editOn : ""}`}
                onClick={() => setEditing((v) => !v)}
                disabled={status !== "done" && !editing}
                aria-pressed={editing}
              >
                {editing ? "加筆を終える" : "加筆する"}
              </button>
              {editing ? (
                <>
                  <div className={styles.toolSwitch} role="radiogroup" aria-label="道具">
                    {(
                      [
                        ["brush", "筆"],
                        ["eraser", "消しゴム"],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={tool === value}
                        className={tool === value ? styles.toolOn : undefined}
                        onClick={() => setTool(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {tool === "eraser" ? (
                    <>
                      <label className={styles.slider}>
                        <span>
                          消しゴムの大きさ <b>{Math.round(eraser.size)}px</b>
                        </span>
                        <input
                          type="range"
                          min={ERASER_LIMITS.size.min}
                          max={ERASER_LIMITS.size.max}
                          step={1}
                          value={eraser.size}
                          onChange={(e) => updateEraser({ size: Number(e.target.value) })}
                        />
                      </label>
                      <label className={styles.slider}>
                        <span>
                          縁のぼかし <b>{Math.round(eraser.softness * 100)}%</b>
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.01}
                          value={eraser.softness}
                          onChange={(e) => updateEraser({ softness: Number(e.target.value) })}
                        />
                      </label>
                    </>
                  ) : null}
                  <p className={styles.hint}>
                    {tool === "eraser"
                      ? "紙の上をドラッグすると、その道筋の墨が消えます。AI が描いた線も消せます。"
                      : "紙の上をドラッグすると、上で選んだ筆で描き足せます。"}
                  </p>
                  <div className={styles.actions}>
                    <button type="button" onClick={() => void undo()} disabled={undoCount === 0}>
                      一筆戻す
                    </button>
                    <button type="button" onClick={clearAdditions} disabled={!hasAdditions}>
                      加筆を消す
                    </button>
                  </div>
                </>
              ) : null}
            </div>

            <div className={styles.block}>
              <label className={styles.label} htmlFor="art-name">
                作品の名前
              </label>
              <input
                id="art-name"
                className={styles.nameInput}
                value={name}
                maxLength={NAME_MAX}
                placeholder={result.drawing.title}
                onChange={(e) => {
                  setName(e.target.value);
                  setDirty(true);
                }}
              />
              <div className={styles.saveRow}>
                <button type="button" className={styles.primary} onClick={save} disabled={status !== "done"}>
                  {savedId ? "保存" : "展示一覧に保存"}
                </button>
                <span className={styles.status}>
                  {message ??
                    (status !== "done"
                      ? "描き上がると保存できます"
                      : !savedId
                        ? "まだ保存していません"
                        : dirty
                          ? "未保存の変更があります"
                          : "保存済み")}
                </span>
              </div>
            </div>

            <div className={styles.exportBlock}>
              <span className={styles.exportTitle}>書き出す</span>
              <div className={styles.exportButtons}>
                <button
                  type="button"
                  onClick={savePng}
                  disabled={status !== "done"}
                  title={status === "done" ? "描き上がった絵を PNG で保存します" : "描き上がると保存できます"}
                >
                  画像
                  <small>PNG</small>
                </button>
                <button
                  type="button"
                  onClick={() => void exportP5("js")}
                  title="p5.js Web Editor の sketch.js に貼り付けて使えます。加筆も含め、描き上がりはこの画像と同じ絵になります"
                >
                  p5.js
                  <small>sketch.js</small>
                </button>
                <button
                  type="button"
                  onClick={() => void exportP5("html")}
                  title="ダブルクリックでそのままブラウザで開けます。加筆も含め、描き上がりはこの画像と同じ絵になります"
                >
                  HTML
                  <small>そのまま開ける</small>
                </button>
              </div>
            </div>
          </section>
        ) : null}

        <footer className={styles.footer}>
          <div className={styles.jsonButtons}>
            <button type="button" className={styles.linkButton} onClick={saveStrokes} disabled={!result}>
              軌跡（JSON）を書き出す
            </button>
            <button type="button" className={styles.linkButton} onClick={() => fileInput.current?.click()}>
              書き出した軌跡を読み込む
            </button>
          </div>
          <input ref={fileInput} type="file" accept="application/json,.json" hidden onChange={loadStrokes} />
          <nav>
            <Link href="/editor" onClick={confirmLeave}>
              筆をつくる
            </Link>
            <Link href="/" onClick={confirmLeave}>
              展示一覧
            </Link>
          </nav>
        </footer>
      </aside>

      <section className={styles.stageWrap}>
        <div
          ref={stageRef}
          className={`${styles.stage} ${canDraw ? styles.drawable : ""} ${canDraw && tool === "eraser" ? styles.erasing : ""}`}
          style={
            {
              aspectRatio: `${stageAspect.width} / ${stageAspect.height}`,
              "--ratio": stageAspect.width / stageAspect.height,
            } as CSSProperties
          }
          data-empty={result ? undefined : ""}
          onPointerDown={onStageDown}
          onPointerMove={onStageMove}
          onPointerUp={onStageUp}
          onPointerCancel={onStageUp}
          onPointerLeave={() => {
            if (cursorRef.current) cursorRef.current.style.opacity = "0";
          }}
        >
          <canvas ref={inkRef} className={styles.ink} />
          <canvas ref={paperRef} className={styles.paper} />
          {canDraw && tool === "eraser" ? (
            <div ref={cursorRef} className={styles.eraserCursor} aria-hidden>
              <span style={{ width: eraser.size, height: eraser.size }} />
              {eraser.softness > 0.05 ? (
                <span
                  className={styles.eraserInner}
                  style={{ width: eraser.size * (1 - eraser.softness), height: eraser.size * (1 - eraser.softness) }}
                />
              ) : null}
            </div>
          ) : null}
          {status === "thinking" ? (
            <p className={styles.overlay}>墨を磨っています… {formatElapsed(elapsed)}</p>
          ) : null}
        </div>

        {/* 描いた絵の操作。パネルをスクロールしなくても、絵を見たまま保存・加筆・書き出しができる */}
        {result ? (
          <div className={styles.toolbar} role="toolbar" aria-label="描いた絵の操作">
            <span className={styles.toolbarStatus} role="status">
              {status === "drawing"
                ? `描いています ${Math.round(progress * 100)}%`
                : status === "thinking"
                  ? `構図を考えています… ${formatElapsed(elapsed)}`
                  : (message ??
                    (!savedId ? "まだ保存していません" : dirty ? "未保存の変更があります" : "保存済み"))}
            </span>
            {status === "drawing" ? (
              <button type="button" onClick={() => playerRef.current?.finish()}>
                すぐ完成させる
              </button>
            ) : null}
            <button
              type="button"
              className={`${editing ? styles.toolbarEditOn : ""}`}
              onClick={() => setEditing((v) => !v)}
              disabled={status !== "done" && !editing}
              aria-pressed={editing}
            >
              {editing ? "加筆を終える" : "加筆する"}
            </button>
            {editing ? (
              <>
                <span className={styles.toolbarTools} role="radiogroup" aria-label="加筆の道具">
                  {(
                    [
                      ["brush", "筆"],
                      ["eraser", "消しゴム"],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={tool === value}
                      className={tool === value ? styles.toolbarToolOn : undefined}
                      onClick={() => setTool(value)}
                    >
                      {label}
                    </button>
                  ))}
                </span>
                <button type="button" onClick={() => void undo()} disabled={undoCount === 0} title="Cmd/Ctrl + Z">
                  一筆戻す
                </button>
              </>
            ) : null}
            <span className={styles.toolbarSep} aria-hidden />
            <button type="button" onClick={savePng} disabled={status !== "done"} title="描き上がった絵を PNG で保存します">
              画像
            </button>
            <button
              type="button"
              onClick={() => void exportP5("js")}
              title="p5.js Web Editor の sketch.js に貼り付けて使えます"
            >
              p5.js
            </button>
            <button type="button" onClick={() => void exportP5("html")} title="ダブルクリックでそのままブラウザで開けます">
              HTML
            </button>
            <button type="button" className={styles.toolbarPrimary} onClick={save} disabled={status !== "done"}>
              {savedId ? "保存" : "展示一覧に保存"}
            </button>
          </div>
        ) : null}
      </section>
    </main>
  );
}

/** 経過秒数を 0:05 のように表す */
const formatElapsed = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
