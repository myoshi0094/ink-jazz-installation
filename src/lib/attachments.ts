/**
 * AI に添える画像の下ごしらえ（ブラウザのみ）。
 * Claude は長辺 1568px を超える画像を縮めて読むので、送る前に縮めて JPEG にし、通信量と料金を抑える。
 */

export const IMAGE_ATTACH_LIMITS = { count: 3, longEdge: 1568, fileBytes: 30 * 1024 * 1024 } as const;

export interface PreparedImage {
  /** 一覧で外す時に使う */
  id: string;
  name: string;
  media_type: "image/jpeg";
  /** base64（data URL の頭は付けない） */
  data: string;
  /** 見本として表示する data URL */
  preview: string;
}

/** 画像を読み、長辺を IMAGE_ATTACH_LIMITS.longEdge 以下に縮めた JPEG にする */
export const prepareImage = async (file: File): Promise<PreparedImage> => {
  const bitmap = await createImageBitmap(file);
  try {
    const k = Math.min(1, IMAGE_ATTACH_LIMITS.longEdge / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * k));
    canvas.height = Math.max(1, Math.round(bitmap.height * k));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas2D is unavailable");
    // 透明な部分は白い紙として扱う
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/jpeg", 0.85);
    return {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      name: file.name,
      media_type: "image/jpeg",
      data: url.slice(url.indexOf(",") + 1),
      preview: url,
    };
  } finally {
    bitmap.close();
  }
};

/** Blob を data URL にする（曲を HTML に埋め込む時など） */
export const blobToDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
