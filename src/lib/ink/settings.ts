/**
 * 筆の設定。エディタで編集し、保存するとインスタレーションと AI 描画の両方に反映される。
 * 既定値は調整前のインスタレーションと同じ見た目になるように選んでいる。
 */

import { clamp } from "./math";

export interface BrushSettings {
  /** 墨の色 #rrggbb */
  inkColor: string;
  /** 和紙の地色 #rrggbb */
  paperColor: string;

  /** 毛の本数 */
  bristleCount: number;
  /** 穂先だけの時の太さ（900px 基準） */
  minWidth: number;
  /** 筆の腹まで押した時の太さ（900px 基準） */
  maxWidth: number;
  /** 筆圧の強さ（倍率） */
  pressure: number;
  /** 毛のばらけ（倍率）。硬く粗い毛ほど乾いた時に広がり、柔らかく揃った毛ほどまとまる */
  bristleSpread: number;
  /** かすれの出やすさ（-0.5 潤う 〜 +0.5 乾く） */
  dryness: number;
  /** にじみの強さ（倍率） */
  bleed: number;
  /** 墨の減りやすさ（倍率） */
  inkUsage: number;

  /** 筆の速さの下限・上限（900px 基準 px/s） */
  speedMin: number;
  speedMax: number;
  /** 線の曲がりやすさ（倍率） */
  curvature: number;
  /** 終筆が「払い」になる割合 0..1 */
  haraiRatio: number;
  /** 一筆の長さ [s] */
  strokeMin: number;
  strokeMax: number;
  /** 休符（間）の長さ [s] */
  restMin: number;
  restMax: number;

  /** 線が消える速さ（倍率、0 で消えない） */
  fadeSpeed: number;
  /** 余白を保つための被覆率の上限 */
  coverageTarget: number;

  /** 気配の感度（倍率） */
  sensitivity: number;
  /** 静けさが戻るまでの時間 [s] */
  calmTime: number;
}

export const DEFAULT_SETTINGS: Readonly<BrushSettings> = Object.freeze({
  inkColor: "#100e13",
  paperColor: "#f6f2e8",
  bristleCount: 40,
  minWidth: 1.2,
  maxWidth: 34,
  pressure: 1,
  bristleSpread: 1,
  dryness: 0,
  bleed: 1,
  inkUsage: 1,
  speedMin: 25,
  speedMax: 340,
  curvature: 1,
  haraiRatio: 0.6,
  strokeMin: 2.5,
  strokeMax: 7,
  restMin: 1.8,
  restMax: 5,
  fadeSpeed: 1,
  coverageTarget: 0.06,
  sensitivity: 1,
  calmTime: 2.5,
});

export type NumericKey = {
  [K in keyof BrushSettings]: BrushSettings[K] extends number ? K : never;
}[keyof BrushSettings];
export type ColorKey = "inkColor" | "paperColor";

export interface NumericField {
  key: NumericKey;
  label: string;
  hint: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
}

export interface FieldGroup {
  title: string;
  colors?: { key: ColorKey; label: string }[];
  fields: NumericField[];
}

/** エディタのパネル構成。範囲は sanitizeSettings のクランプにも使う */
export const FIELD_GROUPS: FieldGroup[] = [
  {
    title: "筆",
    fields: [
      { key: "bristleCount", label: "毛の本数", hint: "多いほど線が密になり、少ないほど筋が目立つ", min: 8, max: 128, step: 1, unit: "本" },
      { key: "minWidth", label: "穂先の太さ", hint: "速く走った時の最も細い線", min: 0.4, max: 12, step: 0.1, unit: "px" },
      { key: "maxWidth", label: "腹の太さ", hint: "ゆっくり押した時の最も太い線", min: 6, max: 150, step: 1, unit: "px" },
      { key: "pressure", label: "筆圧", hint: "全体の押し込みの強さ", min: 0.3, max: 1.6, step: 0.05, unit: "×" },
      { key: "bristleSpread", label: "毛のばらけ", hint: "大きいほど乾いた時に毛が広がり、荒々しい筋になる", min: 0.2, max: 2.5, step: 0.05, unit: "×" },
    ],
  },
  {
    title: "墨",
    colors: [
      { key: "inkColor", label: "墨の色" },
      { key: "paperColor", label: "和紙の色" },
    ],
    fields: [
      { key: "dryness", label: "かすれ", hint: "マイナスで潤い、プラスで乾いて擦れる", min: -0.5, max: 0.5, step: 0.01 },
      { key: "bleed", label: "にじみ", hint: "止まった時に墨が広がる強さ", min: 0, max: 2.5, step: 0.05, unit: "×" },
      { key: "inkUsage", label: "墨の減り", hint: "大きいほど早く墨が切れてかすれる", min: 0.2, max: 3, step: 0.05, unit: "×" },
    ],
  },
  {
    title: "運筆",
    fields: [
      { key: "speedMin", label: "遅い時の速さ", hint: "溜めの速さ", min: 5, max: 200, step: 1, unit: "px/s" },
      { key: "speedMax", label: "速い時の速さ", hint: "走る時の速さ", min: 60, max: 900, step: 5, unit: "px/s" },
      { key: "curvature", label: "曲がり", hint: "線がうねる強さ", min: 0, max: 3, step: 0.05, unit: "×" },
      { key: "haraiRatio", label: "払いの割合", hint: "残りは止めで終わる", min: 0, max: 1, step: 0.05 },
      { key: "strokeMin", label: "一筆の長さ（短）", hint: "", min: 0.5, max: 15, step: 0.1, unit: "s" },
      { key: "strokeMax", label: "一筆の長さ（長）", hint: "", min: 0.5, max: 20, step: 0.1, unit: "s" },
      { key: "restMin", label: "間の長さ（短）", hint: "", min: 0.2, max: 15, step: 0.1, unit: "s" },
      { key: "restMax", label: "間の長さ（長）", hint: "", min: 0.2, max: 20, step: 0.1, unit: "s" },
    ],
  },
  {
    title: "余白と時間",
    fields: [
      { key: "fadeSpeed", label: "消える速さ", hint: "0 にすると線が残り続ける", min: 0, max: 5, step: 0.05, unit: "×" },
      { key: "coverageTarget", label: "墨の量の上限", hint: "画面に占める墨の割合。超えると描くのを控える", min: 0.01, max: 0.4, step: 0.01 },
    ],
  },
  {
    title: "気配",
    fields: [
      { key: "sensitivity", label: "感度", hint: "大きいほど小さな動きにも反応する", min: 0.2, max: 5, step: 0.05, unit: "×" },
      { key: "calmTime", label: "静けさが戻る時間", hint: "", min: 0.3, max: 10, step: 0.1, unit: "s" },
    ],
  },
];

const NUMERIC_FIELDS: NumericField[] = FIELD_GROUPS.flatMap((g) => g.fields);
const HEX = /^#[0-9a-f]{6}$/i;

/** 保存データや AI からの値など、信用できない入力を安全な設定に整える */
export const sanitizeSettings = (input: unknown): BrushSettings => {
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const out: BrushSettings = { ...DEFAULT_SETTINGS };
  for (const f of NUMERIC_FIELDS) {
    const v = src[f.key];
    if (typeof v === "number" && Number.isFinite(v)) out[f.key] = clamp(v, f.min, f.max);
  }
  for (const key of ["inkColor", "paperColor"] as const) {
    const v = src[key];
    if (typeof v === "string" && HEX.test(v)) out[key] = v.toLowerCase();
  }
  out.bristleCount = Math.round(out.bristleCount);
  // 下限と上限の組が逆転しないようにする
  if (out.maxWidth < out.minWidth) out.maxWidth = out.minWidth;
  if (out.speedMax < out.speedMin) out.speedMax = out.speedMin;
  if (out.strokeMax < out.strokeMin) out.strokeMax = out.strokeMin;
  if (out.restMax < out.restMin) out.restMax = out.restMin;
  return out;
};

export const settingsEqual = (a: BrushSettings, b: BrushSettings): boolean =>
  (Object.keys(DEFAULT_SETTINGS) as (keyof BrushSettings)[]).every((k) => a[k] === b[k]);

/* ───────────── 筆の種類 ───────────── */

/** 筆の種類で変わる項目。運筆・余白・気配の設定はそのまま残す */
export const BRUSH_KEYS = [
  "bristleCount",
  "minWidth",
  "maxWidth",
  "pressure",
  "bristleSpread",
  "dryness",
  "bleed",
  "inkUsage",
] as const satisfies readonly NumericKey[];
type BrushKey = (typeof BRUSH_KEYS)[number];

export interface BrushPreset {
  id: string;
  name: string;
  reading: string;
  description: string;
  values: Record<BrushKey, number>;
}

/** 水墨画でよく使う 5 種類の筆 */
export const BRUSH_PRESETS: BrushPreset[] = [
  {
    id: "kengo",
    name: "兼毫",
    reading: "けんごう",
    description: "硬い毛と柔らかい毛を合わせた万能の筆。線にも面にも使える（初期値）",
    values: {
      bristleCount: 40,
      minWidth: 1.2,
      maxWidth: 34,
      pressure: 1,
      bristleSpread: 1,
      dryness: 0,
      bleed: 1,
      inkUsage: 1,
    },
  },
  {
    id: "yogo",
    name: "長鋒羊毫",
    reading: "ちょうほうようごう",
    description: "羊の柔らかく長い毛。墨をたっぷり含み、太くにじむ。山の量感や大きな葉に",
    values: {
      bristleCount: 64,
      minWidth: 1.8,
      maxWidth: 56,
      pressure: 1.2,
      bristleSpread: 0.7,
      dryness: -0.2,
      bleed: 1.9,
      inkUsage: 0.7,
    },
  },
  {
    id: "mensou",
    name: "面相筆",
    reading: "めんそうふで",
    description: "イタチの毛の細く腰の強い筆。にじまず鋭い線で、輪郭や葉脈、細部の描き込みに",
    values: {
      bristleCount: 22,
      minWidth: 0.5,
      maxWidth: 9,
      pressure: 0.85,
      bristleSpread: 0.4,
      dryness: -0.1,
      bleed: 0.3,
      inkUsage: 0.6,
    },
  },
  {
    id: "sanba",
    name: "山馬筆",
    reading: "さんばふで",
    description: "硬く粗い馬の毛。墨がすぐ切れ、荒々しくかすれる。岩肌や樹皮、枯れた枝に",
    values: {
      bristleCount: 18,
      minWidth: 2,
      maxWidth: 40,
      pressure: 1,
      bristleSpread: 2,
      dryness: 0.3,
      bleed: 0.3,
      inkUsage: 1.9,
    },
  },
  {
    id: "tohitsu",
    name: "斗筆",
    reading: "とひつ",
    description: "穂の大きな太筆。墨を多く含み、一筆で大きな面を掃ける。押せば潤った太い帯、走らせればかすれた広い筋に。遠山の面や大きな岩、背景に",
    values: {
      bristleCount: 120,
      minWidth: 4,
      maxWidth: 120,
      pressure: 1.25,
      bristleSpread: 1.2,
      dryness: -0.05,
      bleed: 1.3,
      inkUsage: 0.5,
    },
  },
];

/** 筆の種類を当てはめる。筆以外の設定は変えない */
export const applyPreset = (settings: BrushSettings, preset: BrushPreset): BrushSettings =>
  sanitizeSettings({ ...settings, ...preset.values });

/** 今の設定がどの筆の種類と同じか。調整して変わっていれば null */
export const matchPreset = (settings: BrushSettings): BrushPreset | null =>
  BRUSH_PRESETS.find((p) => BRUSH_KEYS.every((k) => settings[k] === p.values[k])) ?? null;

/* ───────────── 保存 ───────────── */

export const STORAGE_KEY = "ink-jazz:brush-settings:v1";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const browserStorage = (): StorageLike | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

export const parseSettingsJson = (json: string | null): BrushSettings => {
  if (!json) return { ...DEFAULT_SETTINGS };
  try {
    return sanitizeSettings(JSON.parse(json));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
};

export const loadSettings = (storage: StorageLike | null = browserStorage()): BrushSettings =>
  parseSettingsJson(storage?.getItem(STORAGE_KEY) ?? null);

/** 保存に成功したら true */
export const saveSettings = (
  settings: BrushSettings,
  storage: StorageLike | null = browserStorage(),
): boolean => {
  if (!storage) return false;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(sanitizeSettings(settings)));
    return true;
  } catch {
    return false;
  }
};

export const hexToRgb = (hex: string): { r: number; g: number; b: number } => {
  const v = HEX.test(hex) ? hex : DEFAULT_SETTINGS.inkColor;
  return {
    r: parseInt(v.slice(1, 3), 16),
    g: parseInt(v.slice(3, 5), 16),
    b: parseInt(v.slice(5, 7), 16),
  };
};
