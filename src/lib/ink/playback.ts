/**
 * 描く様子を画面の更新に合わせて進める（ブラウザのみ）。
 * 曲を流している間は、曲の再生位置を時計にして描き進めるので、曲と筆がずれない。
 * 曲が無い時・曲が終わった後は、画面の更新の間隔で進める。
 */

export interface Steppable {
  /** dt 秒だけ描き進める。描き終えたら true */
  step(dt: number): boolean;
  progress(): number;
}

/** 曲に追いつく時に一度に進める時間 [s]（描く側の一度に進める上限以下） */
const CHUNK_S = 0.5;

export const runPlayback = (options: {
  player: Steppable;
  audio?: HTMLAudioElement | null;
  onProgress?: (progress: number) => void;
  onDone?: () => void;
}): (() => void) => {
  const { player, audio, onProgress, onDone } = options;
  let raf = 0;
  let lastFrame: number | null = null;
  let lastAudio: number | null = null;
  let shownAt = 0;
  let stopped = false;

  const tick = (now: number) => {
    if (stopped) return;
    let dt: number;
    let finished = false;
    if (audio && !audio.paused && !audio.ended) {
      // 曲の再生位置の進みぶんだけ描く（読み込み待ちで止まれば筆も止まる）
      const t = audio.currentTime;
      dt = lastAudio === null ? t : Math.max(0, t - lastAudio);
      lastAudio = t;
      // 別のタブに移っている間も曲は進むので、戻ったら曲の位置まで追いつく
      // （描く側は一度に進める時間に上限があるので、上限ずつに分けて進める）
      while (dt > CHUNK_S && !finished) {
        finished = player.step(CHUNK_S);
        dt -= CHUNK_S;
      }
    } else {
      dt = lastFrame === null ? 0 : (now - lastFrame) / 1000;
    }
    lastFrame = now;
    if (finished || player.step(dt)) {
      onProgress?.(1);
      onDone?.();
      return;
    }
    if (now - shownAt > 120) {
      shownAt = now;
      onProgress?.(player.progress());
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
  };
};

/**
 * audio.play() の失敗が、ブラウザの自動再生の制限によるものか。
 * 再生の途中で pause() して中断した時（AbortError）は、押して始めてもらう必要はない
 */
export const isAutoplayBlocked = (err: unknown): boolean =>
  !(err instanceof DOMException && err.name === "AbortError");
