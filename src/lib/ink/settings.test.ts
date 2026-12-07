import { describe, expect, it } from "vitest";
import {
  BRUSH_PRESETS,
  DEFAULT_SETTINGS,
  applyPreset,
  matchPreset,
  FIELD_GROUPS,
  STORAGE_KEY,
  loadSettings,
  parseSettingsJson,
  sanitizeSettings,
  saveSettings,
  settingsEqual,
} from "./settings";

const memoryStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    map,
  };
};

describe("筆の設定", () => {
  it("既定値はパネルの範囲内にある", () => {
    for (const f of FIELD_GROUPS.flatMap((g) => g.fields)) {
      expect(DEFAULT_SETTINGS[f.key]).toBeGreaterThanOrEqual(f.min);
      expect(DEFAULT_SETTINGS[f.key]).toBeLessThanOrEqual(f.max);
    }
  });

  it("壊れた入力は既定値になる", () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({ bleed: "たくさん", inkColor: "black", pressure: NaN })).toEqual(DEFAULT_SETTINGS);
    expect(parseSettingsJson("{not json")).toEqual(DEFAULT_SETTINGS);
  });

  it("範囲外の値はクランプされ、毛の本数は整数になる", () => {
    const s = sanitizeSettings({ bleed: 99, dryness: -3, bristleCount: 33.7 });
    expect(s.bleed).toBe(2.5);
    expect(s.dryness).toBe(-0.5);
    expect(s.bristleCount).toBe(34);
  });

  it("下限と上限の組は逆転しない", () => {
    const s = sanitizeSettings({ minWidth: 10, maxWidth: 6, strokeMin: 9, strokeMax: 2 });
    expect(s.maxWidth).toBeGreaterThanOrEqual(s.minWidth);
    expect(s.strokeMax).toBeGreaterThanOrEqual(s.strokeMin);
  });

  it("保存した設定をそのまま読み戻せる", () => {
    const storage = memoryStorage();
    const edited = { ...DEFAULT_SETTINGS, bleed: 1.8, inkColor: "#2a1f3d", bristleCount: 60 };
    expect(saveSettings(edited, storage)).toBe(true);
    expect(storage.map.has(STORAGE_KEY)).toBe(true);
    expect(settingsEqual(loadSettings(storage), edited)).toBe(true);
  });

  it("保存領域が無ければ失敗を返し、読み込みは既定値になる", () => {
    expect(saveSettings(DEFAULT_SETTINGS, null)).toBe(false);
    expect(loadSettings(null)).toEqual(DEFAULT_SETTINGS);
  });
});

describe("筆の種類", () => {
  it("どの筆の値もパネルの範囲内で、そのまま当てはめられる", () => {
    for (const p of BRUSH_PRESETS) {
      const applied = applyPreset(DEFAULT_SETTINGS, p);
      for (const [k, v] of Object.entries(p.values)) expect(applied[k as keyof typeof applied]).toBe(v);
      expect(matchPreset(applied)?.id).toBe(p.id);
    }
  });

  it("初期値は兼毫と同じ", () => {
    expect(matchPreset(DEFAULT_SETTINGS)?.id).toBe("kengo");
  });

  it("筆の種類を替えても、運筆や気配の設定は残る", () => {
    const tuned = { ...DEFAULT_SETTINGS, speedMax: 500, sensitivity: 2, fadeSpeed: 0 };
    const applied = applyPreset(tuned, BRUSH_PRESETS[3]);
    expect(applied.speedMax).toBe(500);
    expect(applied.sensitivity).toBe(2);
    expect(applied.fadeSpeed).toBe(0);
  });

  it("筆の値を調整すると、どの種類にも当てはまらなくなる", () => {
    expect(matchPreset({ ...applyPreset(DEFAULT_SETTINGS, BRUSH_PRESETS[1]), bleed: 0.5 })).toBeNull();
  });
});
