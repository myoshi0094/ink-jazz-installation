import { describe, expect, it } from "vitest";
import { BRUSH_PRESETS, DEFAULT_SETTINGS, STORAGE_KEY, applyPreset } from "./settings";
import {
  EMPTY_WORKS,
  WORKS_KEY,
  createWork,
  deleteWork,
  exhibitSettings,
  loadWorks,
  migrateLegacy,
  parseWorks,
  saveWorks,
  serializeWorks,
  setExhibit,
  uniqueName,
  updateWork,
} from "./works";

const memoryStorage = (init: Record<string, string> = {}) => {
  const map = new Map(Object.entries(init));
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), map };
};

const thick = applyPreset(DEFAULT_SETTINGS, BRUSH_PRESETS.find((p) => p.id === "tohitsu")!);

describe("展示の保存", () => {
  it("最初の展示はトップページの展示になり、2 件目は選ばれない", () => {
    const a = createWork(EMPTY_WORKS, { name: "山", settings: thick }, 1, "a");
    const b = createWork(a.state, { name: "竹", settings: DEFAULT_SETTINGS }, 2, "b");
    expect(b.state.exhibitId).toBe("a");
    expect(exhibitSettings(b.state)).toEqual(thick);
    expect(b.state.works.map((w) => w.id)).toEqual(["b", "a"]); // 新しい順
  });

  it("更新すると中身と日時が変わり、先頭に来る", () => {
    let s = createWork(EMPTY_WORKS, { name: "山", settings: DEFAULT_SETTINGS }, 1, "a").state;
    s = createWork(s, { name: "竹", settings: DEFAULT_SETTINGS }, 2, "b").state;
    s = updateWork(s, "a", { name: "遠山", settings: thick }, 3);
    expect(s.works[0]).toMatchObject({ id: "a", name: "遠山", updatedAt: 3, createdAt: 1 });
    expect(s.works[0].settings).toEqual(thick);
  });

  it("名前が空なら元の名前を残し、長すぎる名前は切る", () => {
    let s = createWork(EMPTY_WORKS, { name: "  ", settings: DEFAULT_SETTINGS }, 1, "a").state;
    expect(s.works[0].name).toBe("無題の展示");
    s = updateWork(s, "a", { name: "" }, 2);
    expect(s.works[0].name).toBe("無題の展示");
    s = updateWork(s, "a", { name: "あ".repeat(100) }, 3);
    expect(s.works[0].name).toHaveLength(40);
  });

  it("展示中の作品を削除すると、トップは初期の筆に戻る", () => {
    const s = createWork(EMPTY_WORKS, { name: "山", settings: thick }, 1, "a").state;
    const after = deleteWork(s, "a");
    expect(after.works).toHaveLength(0);
    expect(after.exhibitId).toBeNull();
    expect(exhibitSettings(after)).toEqual(DEFAULT_SETTINGS);
  });

  it("存在しない展示はトップページに選べない", () => {
    const s = createWork(EMPTY_WORKS, { name: "山", settings: thick }, 1, "a").state;
    expect(setExhibit(s, "zzz").exhibitId).toBeNull();
  });

  it("同じ名前には番号を付ける", () => {
    let s = createWork(EMPTY_WORKS, { name: "竹", settings: DEFAULT_SETTINGS }, 1, "a").state;
    expect(uniqueName(s, "竹")).toBe("竹（2）");
    s = createWork(s, { name: "竹（2）", settings: DEFAULT_SETTINGS }, 2, "b").state;
    expect(uniqueName(s, "竹")).toBe("竹（3）");
    expect(uniqueName(s, "梅")).toBe("梅");
  });

  it("保存して読み戻せる。壊れた項目や重複は捨てる", () => {
    const storage = memoryStorage();
    const s = createWork(EMPTY_WORKS, { name: "山", settings: thick, thumbnail: "data:image/jpeg;base64,AAA" }, 1, "a");
    expect(saveWorks(s.state, storage)).toBe(true);
    expect(loadWorks(storage)).toEqual(s.state);

    const broken = JSON.stringify({
      works: [s.work, s.work, { id: 3 }, null, { ...s.work, id: "x", thumbnail: "javascript:alert(1)" }],
      exhibitId: "missing",
    });
    const parsed = parseWorks(broken);
    expect(parsed.works.map((w) => w.id)).toEqual(["a", "x"]);
    expect(parsed.works[1].thumbnail).toBeNull();
    expect(parsed.exhibitId).toBeNull();
    expect(parseWorks("{oops")).toEqual(EMPTY_WORKS);
  });

  it("容量不足などで書けなければ false を返す", () => {
    const full = { getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); } };
    expect(saveWorks(EMPTY_WORKS, full)).toBe(false);
  });
});

describe("以前の保存の引き継ぎ", () => {
  it("筆の設定が 1 つだけ保存されていれば、最初の展示として引き継ぐ", () => {
    const storage = memoryStorage({ [STORAGE_KEY]: JSON.stringify(thick) });
    expect(migrateLegacy(storage, 5)).toBe(true);
    const s = loadWorks(storage);
    expect(s.works).toHaveLength(1);
    expect(s.works[0]).toMatchObject({ name: "はじめの展示", settings: thick });
    expect(s.exhibitId).toBe(s.works[0].id);
  });

  it("一覧が既にあれば何もしない", () => {
    const storage = memoryStorage({ [STORAGE_KEY]: JSON.stringify(thick), [WORKS_KEY]: serializeWorks(EMPTY_WORKS) });
    expect(migrateLegacy(storage)).toBe(false);
    expect(loadWorks(storage).works).toHaveLength(0);
  });
});

describe("AI の絵の保存", () => {
  const ai = {
    drawing: {
      title: "円相",
      intent: "一筆で円を描く",
      strokes: [
        {
          points: [
            { x: 100, y: 100, p: 0.6 },
            { x: 400, y: 300, p: 0.8 },
          ],
          speed: "slow" as const,
          ink: "wet" as const,
          ending: "harai" as const,
        },
      ],
    },
    aspect: "landscape" as const,
    seed: 42,
    brushLabel: "斗筆（おまかせ）",
    prompt: "円相",
  };
  const additions = {
    width: 2400,
    height: 1600,
    brushes: [DEFAULT_SETTINGS],
    strokes: [{ brush: 0, seed: 3, end: 100, points: [[10, 10, 0, -1, 0.5] as [number, number, number, number, number]] }],
  };

  it("軌跡・乱数の種・加筆ごと保存し、読み直しても同じ", () => {
    const { state, work } = createWork(EMPTY_WORKS, { name: "円相", settings: thick, ai, drawing: additions }, 1, "x");
    expect(work.kind).toBe("ai");
    const back = parseWorks(serializeWorks(state));
    expect(back.works[0]).toEqual(work);
  });

  it("AI の絵は会場の展示にならず、選ぼうとしても選ばれない", () => {
    const first = createWork(EMPTY_WORKS, { name: "絵", settings: thick, ai }, 1, "x");
    expect(first.state.exhibitId).toBeNull();
    expect(setExhibit(first.state, "x").exhibitId).toBeNull();
    const ex = createWork(first.state, { name: "展示", settings: DEFAULT_SETTINGS }, 2, "e");
    expect(ex.state.exhibitId).toBe("e");
  });

  it("加筆と軌跡を更新でき、展示の種類は変わらない", () => {
    const { state } = createWork(EMPTY_WORKS, { name: "絵", settings: thick, ai }, 1, "x");
    const next = updateWork(state, "x", { drawing: additions, ai: { ...ai, seed: 7 } }, 2);
    expect(next.works[0].drawing).toEqual(additions);
    expect(next.works[0].ai?.seed).toBe(7);
    // 展示に AI の軌跡を付けることはできない
    const ex = createWork(EMPTY_WORKS, { name: "展示", settings: thick }, 1, "e");
    expect(updateWork(ex.state, "e", { ai }, 2).works[0].ai).toBeNull();
  });

  it("軌跡が壊れた AI の絵は捨てる", () => {
    const json = JSON.stringify({ works: [{ id: "x", kind: "ai", ai: { aspect: "landscape", drawing: { strokes: 1 } } }] });
    expect(parseWorks(json).works).toHaveLength(0);
  });
});

describe("曲に合わせた AI の絵", () => {
  it("曲の名前・種類・解析を保存し、壊れた解析は捨てる", () => {
    const drawing = {
      title: "t",
      intent: "i",
      strokes: [
        { points: [{ x: 1, y: 1, p: 0.5 }, { x: 9, y: 9, p: 0.5 }], speed: "slow" as const, ink: "wet" as const, ending: "tome" as const, at: 2.5 },
      ],
    };
    const analysis = { duration: 30, bpm: 96, beatOffset: 0.2, beatsPerBar: 4, energyStep: 0.5, energy: [0.2, 0.8], sections: [{ start: 0, end: 30, energy: 0.5, level: "medium" as const }] };
    const ai = { drawing, aspect: "landscape" as const, seed: 1, brushLabel: "兼毫", prompt: "p", music: { name: "song.mp3", type: "audio/mpeg", analysis } };
    const { state, work } = createWork(EMPTY_WORKS, { name: "曲の絵", settings: DEFAULT_SETTINGS, ai }, 1, "m");
    const back = parseWorks(serializeWorks(state)).works[0];
    expect(back).toEqual(work);
    expect(back.ai?.drawing.strokes[0].at).toBe(2.5);
    const broken = JSON.parse(serializeWorks(state));
    broken.works[0].ai.music.analysis = { bpm: "fast" };
    expect(parseWorks(JSON.stringify(broken)).works[0].ai?.music).toBeUndefined();
  });
});

describe("uniqueName（長い名前）", () => {
  it("上限いっぱいの名前でも、番号を付けて重ならない名前を返す", async () => {
    const { NAME_MAX, uniqueName } = await import("./works");
    const long = "あ".repeat(NAME_MAX);
    let state = EMPTY_WORKS;
    const names: string[] = [];
    for (let i = 0; i < 4; i++) {
      const name = uniqueName(state, long);
      expect(name.length).toBeLessThanOrEqual(NAME_MAX);
      expect(names).not.toContain(name);
      names.push(name);
      state = createWork(state, { name, settings: DEFAULT_SETTINGS }).state;
    }
    expect(names[1].endsWith("（2）")).toBe(true);
  });
});
