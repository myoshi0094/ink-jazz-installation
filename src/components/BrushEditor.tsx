"use client";

/**
 * 展示の編集。全画面のプレビューの上にパネルを重ね、値を動かすとその場で筆致が変わる。
 * workId があればその展示を読み込んで上書き保存し、無ければ新しい展示として保存する。
 */

import { isTyping } from "@/lib/keyboard";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ChangeEvent, type MouseEvent } from "react";
import InkJazzInstallation, {
  IGNORE_PRESENCE_ATTR,
  type BrushMode,
  type HandTool,
  type InkController,
} from "./InkJazzInstallation";
import { DEFAULT_ERASER, ERASER_LIMITS, sanitizeEraser, type EraserOptions } from "@/lib/ink/eraser";
import {
  BRUSH_PRESETS,
  DEFAULT_SETTINGS,
  FIELD_GROUPS,
  applyPreset,
  matchPreset,
  sanitizeSettings,
  settingsEqual,
  type BrushSettings,
  type ColorKey,
  type NumericField,
} from "@/lib/ink/settings";
import { handDrawingSketch, installationSketch, safeFileName, sketchHtml } from "@/lib/ink/sketch/exportSketch";
import { commitWorks, readWorks, useWorks } from "@/lib/ink/useWorks";
import { NAME_MAX, createWork, findWork, setExhibit, uniqueName, updateWork } from "@/lib/ink/works";
import { downloadBlob, downloadText, stamp } from "@/lib/download";
import styles from "./BrushEditor.module.css";
import { useDraggablePanel } from "./useDraggablePanel";

const decimals = (step: number) => (step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step))));

/** 動かしたパネルの位置を覚えておく場所 */
const PANEL_POSITION_KEY = "ink-jazz:editor-panel:v1";

export default function BrushEditor({ workId }: { workId: string | null }) {
  const router = useRouter();
  const { state, ready } = useWorks();
  const work = findWork(state, workId);
  const missing = ready && workId !== null && !work;
  const saved = work?.settings ?? DEFAULT_SETTINGS;
  const savedName = work?.name ?? "";
  const isExhibit = !!work && state.exhibitId === work.id;

  /** 未保存の編集。null は保存済みと同じ */
  const [draft, setDraft] = useState<BrushSettings | null>(null);
  const [draftName, setDraftName] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  const [mode, setMode] = useState<BrushMode>("hand");
  const [tool, setTool] = useState<HandTool>("brush");
  const [eraser, setEraser] = useState<EraserOptions>(DEFAULT_ERASER);
  const updateEraser = (patch: Partial<EraserOptions>) => setEraser((e) => sanitizeEraser({ ...e, ...patch }));
  const [undoCount, setUndoCount] = useState(0);
  /** 保存してから、手で描いた絵が変わったか（描いた・戻した・消した） */
  const [drawingChanged, setDrawingChanged] = useState(false);
  /** 和紙の上に手で描いた絵があるか（drawingChanged の時だけ意味を持つ） */
  const [hasDrawing, setHasDrawing] = useState(false);
  const controller = useRef<InkController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const panelDrag = useDraggablePanel({ storageKey: PANEL_POSITION_KEY, panelRef, open });

  const current = draft ?? saved;
  const preset = matchPreset(current);
  const name = draftName ?? savedName;
  const settingsChanged = draft !== null && !settingsEqual(draft, saved);
  const nameChanged = draftName !== null && draftName.trim() !== savedName;
  const dirty = settingsChanged || nameChanged || drawingChanged;
  const canExportDrawing = drawingChanged ? hasDrawing : !!work?.drawing;
  /** まだ一覧に無い展示は、変更が無くても保存できる */
  const canSave = !work || dirty;

  const notify = (text: string) => {
    setMessage(text);
    setTimeout(() => setMessage((m) => (m === text ? null : m)), 2400);
  };

  const update = (patch: Partial<BrushSettings>) => setDraft(sanitizeSettings({ ...current, ...patch }));

  const onDrawingChange = () => {
    setDrawingChanged(true);
    setHasDrawing(!!controller.current?.drawing());
  };

  // 開いた時の展示に手で描いた絵があれば、和紙へ描き直す。
  // 保存して展示の id が変わっても（新しい展示として保存）、和紙にはもう描いてあるので描き直さない
  const [openedId] = useState(workId);
  const openedDrawing = findWork(state, openedId)?.drawing ?? null;

  const resetDraft = () => {
    setDraft(null);
    setDraftName(null);
    setDrawingChanged(false);
  };

  /** 保存した状態に戻す。手で描いた絵も保存した時の絵に描き直す */
  const revert = () => {
    if (drawingChanged) {
      controller.current?.clear();
      if (work?.drawing) controller.current?.loadDrawing(work.drawing);
    }
    resetDraft();
  };

  const failed = () => notify("保存できませんでした。ブラウザの保存領域がいっぱいの可能性があります");

  const save = () => {
    // 別タブでの変更を消さないよう、保存の直前に最新の一覧を読み直す
    const latest = readWorks();
    const thumbnail = controller.current?.thumbnail() ?? null;
    const drawing = controller.current?.drawing() ?? null;
    const target = findWork(latest, work?.id);
    if (target) {
      if (!commitWorks(updateWork(latest, target.id, { name, settings: current, thumbnail, drawing }))) return failed();
      resetDraft();
      notify("保存しました");
      return;
    }
    const created = createWork(latest, {
      name: uniqueName(latest, name || "無題の展示"),
      settings: current,
      thumbnail,
      drawing,
    });
    if (!commitWorks(created.state)) return failed();
    resetDraft();
    notify("新しい展示として保存しました");
    router.replace(`/editor?id=${created.work.id}`);
  };

  const saveAsNew = () => {
    const latest = readWorks();
    const created = createWork(latest, {
      name: uniqueName(latest, work ? `${name}のコピー` : name || "無題の展示"),
      settings: current,
      thumbnail: controller.current?.thumbnail() ?? null,
      drawing: controller.current?.drawing() ?? null,
    });
    if (!commitWorks(created.state)) return failed();
    resetDraft();
    notify("別の展示として保存しました");
    router.replace(`/editor?id=${created.work.id}`);
  };

  const useAsExhibit = () => {
    if (!work) return;
    if (commitWorks(setExhibit(readWorks(), work.id))) notify("会場の展示にしました");
    else failed();
  };

  /** 保存していない変更がある時は、画面を移る前に確認する */
  const confirmLeave = (e: MouseEvent) => {
    if (dirty && !window.confirm("保存していない変更があります。破棄して移動しますか？")) e.preventDefault();
  };

  // 未保存のまま離れようとしたら確認する
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const undo = () => void controller.current?.undo();

  // Cmd/Ctrl + S で保存、Cmd/Ctrl + Z で一筆戻す
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === "s") {
        e.preventDefault();
        saveRef.current();
      } else if (key === "z" && !e.shiftKey) {
        // 名前を入力している時は、文字の取り消しに任せる
        if (isTyping(e.target)) return;
        e.preventDefault();
        void controller.current?.undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(current, null, 2)], { type: "application/json" });
    downloadBlob(blob, `brush-settings-${stamp()}.json`);
  };

  const importJson = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      setDraft(sanitizeSettings(JSON.parse(await file.text())));
      notify("読み込みました。保存すると展示に反映されます");
    } catch {
      notify("JSON を読み込めませんでした");
    }
  };

  const exportPng = () => {
    controller.current?.snapshot()?.toBlob((blob) => {
      if (blob) downloadBlob(blob, `ink-${stamp()}.png`);
    }, "image/png");
  };

  /**
   * p5.js のスケッチとして書き出す。
   * auto: いまの筆で自動に描き続ける展示。drawing: 和紙に手で描いた絵を、同じ筆で一筆ずつ描き直す
   */
  const exportP5 = (kind: "auto" | "drawing", format: "js" | "html") => {
    const title = name.trim() || "無題の展示";
    let sketch: string;
    if (kind === "auto") {
      sketch = installationSketch({ name: title, settings: current });
    } else {
      const drawing = controller.current?.drawing();
      if (!drawing) return notify("手で描いた絵がありません。「手で描く」で描いてから書き出してください");
      sketch = handDrawingSketch({ name: title, drawing });
    }
    const file = `${safeFileName(title, "ink")}${kind === "drawing" ? "-描いた絵" : ""}`;
    if (format === "js") downloadText(sketch, `${file}-sketch.js`, "text/javascript");
    else downloadText(sketchHtml(title, sketch), `${file}.html`, "text/html");
    notify(format === "js" ? "p5.js のスケッチを書き出しました" : "そのまま開ける HTML を書き出しました");
  };

  const renderField = (f: NumericField) => {
    const value = current[f.key];
    const digits = decimals(f.step);
    const changed = value !== DEFAULT_SETTINGS[f.key];
    return (
      <label key={f.key} className={styles.field} title={f.hint || undefined}>
        <span className={styles.fieldHead}>
          <span className={changed ? styles.labelChanged : undefined}>{f.label}</span>
          <span className={styles.value}>
            {value.toFixed(digits)}
            {f.unit ? <small>{f.unit}</small> : null}
          </span>
        </span>
        <input
          type="range"
          min={f.min}
          max={f.max}
          step={f.step}
          value={value}
          onChange={(e) => update({ [f.key]: Number(e.target.value) })}
          {...resetOnDoubleClick(() => update({ [f.key]: DEFAULT_SETTINGS[f.key] }))}
        />
        {f.hint ? <span className={styles.hint}>{f.hint}</span> : null}
      </label>
    );
  };

  const renderColor = (c: { key: ColorKey; label: string }) => (
    <label key={c.key} className={styles.color}>
      <input type="color" value={current[c.key]} onChange={(e) => update({ [c.key]: e.target.value })} />
      <span>{c.label}</span>
      <code>{current[c.key]}</code>
    </label>
  );

  return (
    <>
      <InkJazzInstallation
        settings={current}
        mode={mode}
        tool={tool}
        eraser={eraser}
        showCursor
        controllerRef={controller}
        onUndoCountChange={setUndoCount}
        onDrawingChange={onDrawingChange}
        initialDrawing={openedDrawing}
        drawingKey={openedId}
      />

      <aside
        ref={panelRef}
        className={`${styles.panel} ${open ? "" : styles.closed} ${panelDrag.dragging ? styles.dragging : ""}`}
        style={panelDrag.style}
        {...{ [IGNORE_PRESENCE_ATTR]: "" }}
      >
        <header
          className={`${styles.header} ${styles.handle}`}
          title="ドラッグで動かせます。ダブルクリックで右端に戻ります"
          {...panelDrag.handleProps}
        >
          <h1>{work ? "展示の編集" : "新しい展示"}</h1>
          <div className={styles.headerButtons}>
            {mode === "hand" ? (
              <button
                type="button"
                className={styles.toggle}
                onClick={undo}
                disabled={undoCount === 0}
                title="直前の一筆を取り消す（Cmd/Ctrl + Z）"
              >
                一筆戻す
              </button>
            ) : null}
            <button type="button" className={styles.toggle} onClick={() => setOpen((v) => !v)}>
              {open ? "隠す" : "開く"}
            </button>
          </div>
        </header>

        {open ? (
          <>
            <div className={styles.work}>
              {missing ? (
                <p className={styles.warn}>
                  この展示は見つかりませんでした。削除された可能性があります。保存すると新しい展示になります。
                </p>
              ) : null}
              <label className={styles.nameField}>
                <span>展示の名前</span>
                <input
                  type="text"
                  value={name}
                  maxLength={NAME_MAX}
                  placeholder="無題の展示"
                  onChange={(e) => setDraftName(e.target.value)}
                />
              </label>
              {work ? (
                <div className={styles.exhibitRow}>
                  {isExhibit ? (
                    <span className={styles.badge}>会場で展示中</span>
                  ) : (
                    <button type="button" onClick={useAsExhibit}>
                      会場の展示にする
                    </button>
                  )}
                </div>
              ) : null}
            </div>

            <div className={styles.modes} role="radiogroup" aria-label="筆の動かし方">
              {(
                [
                  ["hand", "手で描く"],
                  ["auto", "自動で描く"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={mode === value}
                  className={mode === value ? styles.modeOn : undefined}
                  onClick={() => setMode(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            {mode === "hand" ? (
              <div className={styles.tools}>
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
                    <label className={styles.field}>
                      <span className={styles.fieldHead}>
                        <span>消しゴムの大きさ</span>
                        <span className={styles.value}>
                          {Math.round(eraser.size)}
                          <small>px</small>
                        </span>
                      </span>
                      <input
                        type="range"
                        min={ERASER_LIMITS.size.min}
                        max={ERASER_LIMITS.size.max}
                        step={1}
                        value={eraser.size}
                        onChange={(e) => updateEraser({ size: Number(e.target.value) })}
                        {...resetOnDoubleClick(() => updateEraser({ size: DEFAULT_ERASER.size }))}
                      />
                    </label>
                    <label className={styles.field}>
                      <span className={styles.fieldHead}>
                        <span>縁のぼかし</span>
                        <span className={styles.value}>
                          {Math.round(eraser.softness * 100)}
                          <small>%</small>
                        </span>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={eraser.softness}
                        onChange={(e) => updateEraser({ softness: Number(e.target.value) })}
                        {...resetOnDoubleClick(() => updateEraser({ softness: DEFAULT_ERASER.softness }))}
                      />
                      <span className={styles.hint}>0% で縁がくっきり、100% で中心から縁までなだらかに薄く消える</span>
                    </label>
                  </>
                ) : null}
              </div>
            ) : null}
            <p className={styles.lead}>
              {mode === "hand" && tool === "eraser"
                ? "和紙の上をドラッグすると、その道筋の墨が消えて和紙の地に戻ります。タップするとその場を丸く消します。消した跡も「一筆戻す」で取り消せます。"
                : mode === "hand"
                ? "和紙の上をドラッグすると、その筆で描けます。指やペンでも描けます。ゆっくり動かすと太くにじみ、速く払うと細くかすれます。タップすると点を打ち、押さえたまま止めると墨がにじみ広がります。"
                : "展示と同じく、筆が自動で描きます。和紙の上でマウスを動かすと「乱れた気配」を試せます。"}
              つまみの値はすぐ筆に反映され、ダブルクリックで初期値に戻ります。
            </p>

            <div className={styles.groups}>
              <section className={styles.group}>
                <h2>筆の種類</h2>
                <div className={styles.presets} role="radiogroup" aria-label="筆の種類">
                  {BRUSH_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      role="radio"
                      aria-checked={preset?.id === p.id}
                      className={preset?.id === p.id ? styles.presetOn : undefined}
                      title={p.description}
                      onClick={() => setDraft(applyPreset(current, p))}
                    >
                      <span className={styles.presetName}>{p.name}</span>
                      <span className={styles.presetReading}>{p.reading}</span>
                    </button>
                  ))}
                </div>
                <p className={styles.presetNote}>
                  {preset
                    ? preset.description
                    : "下の値を調整した、自分だけの筆です。種類を選ぶと筆の項目がその筆の値に戻ります。"}
                </p>
              </section>
              {FIELD_GROUPS.map((g) => (
                <section key={g.title} className={styles.group}>
                  <h2>{g.title}</h2>
                  {g.colors?.map(renderColor)}
                  {g.fields.map(renderField)}
                </section>
              ))}
            </div>

            <footer className={styles.footer}>
              <div className={styles.saveRow}>
                <button type="button" className={styles.primary} onClick={save} disabled={!canSave}>
                  保存
                </button>
                <span className={styles.status} role="status">
                  {message ?? (!work ? "まだ保存していません" : dirty ? "未保存の変更があります" : "保存済み")}
                </span>
              </div>
              <div className={styles.actions}>
                <button type="button" onClick={saveAsNew} disabled={!work}>
                  別の展示として保存
                </button>
                <button type="button" onClick={revert} disabled={!dirty}>
                  保存した状態に戻す
                </button>
                <button type="button" onClick={() => setDraft({ ...DEFAULT_SETTINGS })}>
                  初期値に戻す
                </button>
                <button type="button" onClick={() => controller.current?.clear()}>
                  和紙を消す
                </button>
                <button type="button" onClick={exportPng}>
                  画像を保存
                </button>
                <button type="button" onClick={exportJson}>
                  設定を書き出す
                </button>
                <button type="button" onClick={() => fileInput.current?.click()}>
                  設定を読み込む
                </button>
                <input ref={fileInput} type="file" accept="application/json,.json" hidden onChange={importJson} />
              </div>
              <div className={styles.exportBlock}>
                <span className={styles.exportTitle}>p5.js で書き出す</span>
                {(
                  [
                    ["auto", "自動で描き続ける展示", "いまの筆で、展示と同じく自動に描き続けます"],
                    ["drawing", "手で描いた絵", "和紙に手で描いた絵を、同じ筆・同じ間合いで一筆ずつ描き直します"],
                  ] as const
                ).map(([kind, label, hint]) => {
                  const disabled = kind === "drawing" && !canExportDrawing;
                  return (
                    <div key={kind} className={styles.exportRow} title={hint}>
                      <span>{label}</span>
                      <button
                        type="button"
                        onClick={() => exportP5(kind, "js")}
                        disabled={disabled}
                        aria-label={`${label}を sketch.js で書き出す`}
                        title="p5.js Web Editor の sketch.js に貼り付けて使えます"
                      >
                        sketch.js
                      </button>
                      <button
                        type="button"
                        onClick={() => exportP5(kind, "html")}
                        disabled={disabled}
                        aria-label={`${label}を HTML で書き出す`}
                        title="ダブルクリックでそのままブラウザで開けます"
                      >
                        HTML
                      </button>
                    </div>
                  );
                })}
              </div>
              <nav className={styles.links}>
                <Link href="/" onClick={confirmLeave}>
                  展示一覧
                </Link>
                {work ? (
                  <Link href={`/works/${work.id}`} target="_blank" rel="noopener">
                    この展示を開く
                  </Link>
                ) : null}
                <Link href={work ? `/ai?brush=${work.id}` : "/ai"} onClick={confirmLeave}>
                  AI に描かせる
                </Link>
              </nav>
            </footer>
          </>
        ) : null}
      </aside>
    </>
  );
}

/**
 * スライダーをダブルクリックした時に初期値へ戻す。
 * Chrome などはスライダーに dblclick を送らないので、2 回目の click（detail が 2）でも戻す。
 * dblclick が届くブラウザでは両方で戻すが、同じ値にするだけなので問題ない
 */
const resetOnDoubleClick = (reset: () => void) => ({
  onClick: (e: { detail: number }) => {
    if (e.detail === 2) reset();
  },
  onDoubleClick: reset,
});
