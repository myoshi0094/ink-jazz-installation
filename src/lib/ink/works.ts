/**
 * 保存した展示。展示は「名前付きの筆の設定」と見本画像の組で、ブラウザ（localStorage）に何件でも保存できる。
 * そのうち 1 件を「会場の展示」に選ぶと、会場用の全画面ページ（/exhibit）がその筆で描く。
 *
 * ここは保存領域を引数で受け取る純粋な処理だけを置き、React からの購読は useWorks.ts で行う。
 */

import type { AiArt, ArtMusic } from "./artwork";
import { parseMusicAnalysis } from "./music";
import { parseHandDrawing, type HandDrawing } from "./handDrawing";
import { DrawingSchema, isAspect, normalizeDrawing } from "./strokes";
import { DEFAULT_SETTINGS, STORAGE_KEY, parseSettingsJson, sanitizeSettings, type BrushSettings } from "./settings";

export const WORKS_KEY = "ink-jazz:works:v1";

/** 作品の種類。exhibit: 筆で自動に描き続ける展示（エディタで作る）。ai: AI に描かせた絵（AI 画面で作る） */
export type WorkKind = "exhibit" | "ai";

/** 保存する AI の絵（筆の設定は Work.settings に持つ） */
export type SavedAiArt = Omit<AiArt, "settings">;

export interface Work {
  id: string;
  kind: WorkKind;
  /** AI の絵なら、その軌跡・紙の形・乱数の種など */
  ai: SavedAiArt | null;
  name: string;
  settings: BrushSettings;
  /** 見本画像（JPEG の data URL）。無ければ null */
  thumbnail: string | null;
  /** 手で描いた絵の筆運び（AI の絵では、その上の加筆）。描いていなければ null */
  drawing: HandDrawing | null;
  createdAt: number;
  updatedAt: number;
}

export interface WorksState {
  /** 新しく更新したものが先頭 */
  works: Work[];
  /** 会場で流す作品（/exhibit） */
  exhibitId: string | null;
}

export const EMPTY_WORKS: WorksState = Object.freeze({ works: [], exhibitId: null }) as WorksState;

export const NAME_MAX = 40;

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const cleanName = (v: unknown, fallback = "無題の展示"): string => {
  const name = typeof v === "string" ? v.trim().slice(0, NAME_MAX) : "";
  return name || fallback;
};

const sortWorks = (works: Work[]): Work[] => [...works].sort((a, b) => b.updatedAt - a.updatedAt);

/** 保存した曲の情報（曲のファイル自体は IndexedDB）を読む */
const parseArtMusic = (v: unknown): ArtMusic | null => {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const analysis = parseMusicAnalysis(r.analysis);
  if (!analysis) return null;
  return {
    name: typeof r.name === "string" && r.name ? r.name.slice(0, 120) : "曲",
    type: typeof r.type === "string" && r.type.startsWith("audio/") ? r.type : "audio/mpeg",
    analysis,
  };
};

/** 保存した AI の絵を読み、描けない時は null */
const parseAi = (v: unknown): SavedAiArt | null => {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  if (!isAspect(r.aspect)) return null;
  const parsed = DrawingSchema.safeParse(r.drawing);
  if (!parsed.success) return null;
  const drawing = normalizeDrawing(parsed.data, r.aspect);
  if (drawing.strokes.length === 0) return null;
  const music = parseArtMusic(r.music);
  return {
    drawing,
    aspect: r.aspect,
    seed: typeof r.seed === "number" && Number.isFinite(r.seed) ? r.seed >>> 0 : 1,
    brushLabel: typeof r.brushLabel === "string" ? r.brushLabel.slice(0, 80) : "",
    prompt: typeof r.prompt === "string" ? r.prompt.slice(0, 400) : "",
    ...(typeof r.model === "string" && r.model ? { model: r.model.slice(0, 80) } : {}),
    ...(music ? { music } : {}),
  };
};

/** 保存データを読み、壊れた項目は捨てる */
export const parseWorks = (json: string | null): WorksState => {
  if (!json) return EMPTY_WORKS;
  try {
    const raw = JSON.parse(json) as { works?: unknown; exhibitId?: unknown };
    const works: Work[] = [];
    const seen = new Set<string>();
    for (const w of Array.isArray(raw.works) ? raw.works : []) {
      if (!w || typeof w !== "object") continue;
      const r = w as Record<string, unknown>;
      if (typeof r.id !== "string" || !r.id || seen.has(r.id)) continue;
      const ai = r.kind === "ai" ? parseAi(r.ai) : null;
      // 軌跡が壊れた AI の絵は描けないので捨てる
      if (r.kind === "ai" && !ai) continue;
      seen.add(r.id);
      const createdAt = typeof r.createdAt === "number" ? r.createdAt : 0;
      works.push({
        id: r.id,
        name: cleanName(r.name),
        kind: ai ? "ai" : "exhibit",
        ai,
        settings: sanitizeSettings(r.settings),
        thumbnail: typeof r.thumbnail === "string" && r.thumbnail.startsWith("data:image/") ? r.thumbnail : null,
        drawing: parseHandDrawing(r.drawing),
        createdAt,
        updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : createdAt,
      });
    }
    const exhibitId = typeof raw.exhibitId === "string" && seen.has(raw.exhibitId) ? raw.exhibitId : null;
    return { works: sortWorks(works), exhibitId };
  } catch {
    return EMPTY_WORKS;
  }
};

export const serializeWorks = (state: WorksState): string => JSON.stringify(state);

export const findWork = (state: WorksState, id: string | null | undefined): Work | null =>
  (id && state.works.find((w) => w.id === id)) || null;

export const exhibitWork = (state: WorksState): Work | null => findWork(state, state.exhibitId);

/** 会場の展示で描く筆。選んだ作品が無ければ初期の筆 */
export const exhibitSettings = (state: WorksState): BrushSettings =>
  exhibitWork(state)?.settings ?? DEFAULT_SETTINGS;

export const newId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const createWork = (
  state: WorksState,
  input: {
    name: string;
    settings: BrushSettings;
    thumbnail?: string | null;
    drawing?: HandDrawing | null;
    /** AI の絵として保存する時に渡す */
    ai?: SavedAiArt | null;
  },
  now: number = Date.now(),
  id: string = newId(),
): { state: WorksState; work: Work } => {
  const work: Work = {
    id,
    name: cleanName(input.name),
    kind: input.ai ? "ai" : "exhibit",
    ai: input.ai ?? null,
    settings: sanitizeSettings(input.settings),
    thumbnail: input.thumbnail ?? null,
    drawing: input.drawing ?? null,
    createdAt: now,
    updatedAt: now,
  };
  // 最初の展示は、そのまま会場の展示に使う（AI の絵は会場の展示にはしない）
  const exhibitId = state.exhibitId ?? (work.kind === "exhibit" ? id : null);
  return { state: { works: sortWorks([work, ...state.works]), exhibitId }, work };
};

export const updateWork = (
  state: WorksState,
  id: string,
  patch: Partial<Pick<Work, "name" | "settings" | "thumbnail" | "drawing" | "ai">>,
  now: number = Date.now(),
): WorksState => ({
  ...state,
  works: sortWorks(
    state.works.map((w) =>
      w.id !== id
        ? w
        : {
            ...w,
            name: patch.name !== undefined ? cleanName(patch.name, w.name) : w.name,
            settings: patch.settings ? sanitizeSettings(patch.settings) : w.settings,
            thumbnail: patch.thumbnail !== undefined ? patch.thumbnail : w.thumbnail,
            drawing: patch.drawing !== undefined ? patch.drawing : w.drawing,
            ai: w.kind === "ai" && patch.ai ? patch.ai : w.ai,
            updatedAt: now,
          },
    ),
  ),
});

/** 削除する。展示に使っていた作品なら、展示は空になる（会場の展示は初期の筆で描く） */
export const deleteWork = (state: WorksState, id: string): WorksState => ({
  works: state.works.filter((w) => w.id !== id),
  exhibitId: state.exhibitId === id ? null : state.exhibitId,
});

export const setExhibit = (state: WorksState, id: string | null): WorksState => ({
  ...state,
  // 会場で流せるのは、筆で自動に描く展示だけ
  exhibitId: id && findWork(state, id)?.kind === "exhibit" ? id : null,
});

/** 同じ名前が既にあれば「（2）」などを付けて重ならない名前にする */
export const uniqueName = (state: WorksState, base: string): string => {
  const name = cleanName(base);
  const names = new Set(state.works.map((w) => w.name));
  if (!names.has(name)) return name;
  for (let n = 2; ; n++) {
    // 長い名前は、番号が切れないよう名前の側を詰める（番号まで切ると同じ名前が続き、終わらなくなる）
    const suffix = `（${n}）`;
    const candidate = `${name.slice(0, Math.max(0, NAME_MAX - suffix.length))}${suffix}`;
    if (!names.has(candidate)) return candidate;
  }
};

/* ───────────── 保存領域 ───────────── */

export const loadWorks = (storage: StorageLike | null): WorksState => parseWorks(storage?.getItem(WORKS_KEY) ?? null);

/** 保存に成功したら true（容量不足などで失敗すると false） */
export const saveWorks = (state: WorksState, storage: StorageLike | null): boolean => {
  if (!storage) return false;
  try {
    storage.setItem(WORKS_KEY, serializeWorks(state));
    return true;
  } catch {
    return false;
  }
};

/**
 * 一覧ができる前の「筆の設定が 1 つだけ」の保存を、最初の展示として引き継ぐ。
 * 引き継いだら true。一覧が既にあれば何もしない
 */
export const migrateLegacy = (storage: StorageLike | null, now: number = Date.now()): boolean => {
  if (!storage) return false;
  try {
    if (storage.getItem(WORKS_KEY) !== null) return false;
    const legacy = storage.getItem(STORAGE_KEY);
    if (legacy === null) return false;
    const { state } = createWork(EMPTY_WORKS, { name: "はじめの展示", settings: parseSettingsJson(legacy) }, now);
    return saveWorks(state, storage);
  } catch {
    return false;
  }
};
