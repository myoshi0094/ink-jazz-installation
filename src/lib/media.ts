/**
 * 作品に添えた曲のファイルを、ブラウザの IndexedDB に保存する。
 * 曲は数 MB あり、展示の一覧（localStorage、上限約 5MB）には入らないので、作品の id ごとに別に置く。
 */

const DB_NAME = "ink-jazz-media";
const STORE = "audio";

export interface StoredAudio {
  blob: Blob;
  name: string;
  type: string;
}

const open = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB is unavailable"));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const run = async <T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error ?? req.error);
      tx.onabort = () => reject(tx.error ?? new Error("aborted"));
    });
  } finally {
    db.close();
  }
};

/** 作品の曲を保存する（同じ id なら置き換える）。保存できなければ false */
export const putAudio = async (id: string, audio: StoredAudio): Promise<boolean> => {
  try {
    await run("readwrite", (s) => s.put(audio, id));
    return true;
  } catch {
    return false;
  }
};

/** 作品の曲を読む。無ければ null */
export const getAudio = async (id: string): Promise<StoredAudio | null> => {
  try {
    const v = await run<unknown>("readonly", (s) => s.get(id));
    if (v && typeof v === "object" && (v as StoredAudio).blob instanceof Blob) return v as StoredAudio;
    return null;
  } catch {
    return null;
  }
};

/** 作品の曲を消す（作品を削除した時など） */
export const deleteAudio = async (id: string): Promise<void> => {
  try {
    await run("readwrite", (s) => s.delete(id));
  } catch {
    // 消せなくても一覧には影響しない
  }
};
