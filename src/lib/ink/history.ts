/**
 * 一筆ごとの取り消し。筆を置く直前のインク層を覚えておき、新しい順に戻す。
 * 全画面のキャンバスをそのまま持つと重いので、すぐ写しを取ってから PNG に圧縮して持つ（墨の少ない和紙はとても小さくなる）。
 */

export interface CanvasHistory<T = undefined> {
  /**
   * 現在の状態を覚える（筆を置く直前・和紙を消す直前に呼ぶ）。
   * meta には、その操作を戻す時に要る情報（例: 和紙を消す前の記録）を添えられる
   */
  push(meta?: T): void;
  /** 1 つ前の状態に戻す。戻せたら、覚えた時に添えた meta を返す。戻せなければ null */
  undo(): Promise<{ meta: T | undefined } | null>;
  /** 履歴を捨てる（キャンバスの大きさが変わった時など） */
  reset(): void;
  readonly size: number;
}

export const createCanvasHistory = <T = undefined>(
  canvas: HTMLCanvasElement,
  limit = 20,
  onChange?: (size: number) => void,
): CanvasHistory<T> => {
  let entries: { image: Promise<Blob | null>; meta: T | undefined }[] = [];
  let generation = 0;
  const changed = () => onChange?.(entries.length);

  return {
    get size() {
      return entries.length;
    },

    push(meta) {
      // 描き始める前に同期的に写しを取る。圧縮は後から非同期で進める
      const copy = document.createElement("canvas");
      copy.width = canvas.width;
      copy.height = canvas.height;
      copy.getContext("2d")?.drawImage(canvas, 0, 0);
      entries.push({ image: new Promise((resolve) => copy.toBlob(resolve, "image/png")), meta });
      if (entries.length > limit) entries = entries.slice(-limit);
      changed();
    },

    async undo() {
      // 写しの読み込みを待つ間に新しい一筆が始まることがある。その時に古い写しで上書きすると新しい一筆が消え、
      // 呼んだ側が記録から除く一筆もずれる。なので、待ち終えてもまだ最新の履歴である時だけ戻し、その場で取り出す
      const entry = entries[entries.length - 1];
      if (!entry) return null;
      const gen = generation;
      const blob = await entry.image;
      const current = () => gen === generation && entries[entries.length - 1] === entry;
      if (!blob || !current()) return null;
      const bitmap = await createImageBitmap(blob);
      const ctx = canvas.getContext("2d");
      if (!current() || !ctx) {
        bitmap.close();
        return null;
      }
      entries.pop();
      changed();
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = "copy";
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      ctx.restore();
      bitmap.close();
      return { meta: entry.meta };
    },

    reset() {
      generation++;
      entries = [];
      changed();
    },
  };
};
