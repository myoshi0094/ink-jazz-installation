/**
 * p5.js 形式の書き出し。読みやすい sketch.js（setup / draw）の下に、墨の処理（ランタイム）を同梱する。
 * sketch.js は p5.js Web Editor にそのまま貼り付けられ、HTML 版は p5.js を CDN から読んでそのまま開ける。
 */

import type { HandDrawing } from "../handDrawing";
import type { MusicAnalysis } from "../music";
import { FIELD_GROUPS, sanitizeSettings, type BrushSettings } from "../settings";
import { ASPECTS, type Aspect } from "../aspects";
import type { Drawing } from "../strokes";
import { INK_RUNTIME_JS } from "./runtime.generated";

/** HTML 版が読み込む p5.js（アプリが使っている版と同じ） */
export const P5_CDN = "https://cdn.jsdelivr.net/npm/p5@2.3.4/lib/p5.min.js";

const RUNTIME_BLOCK = [
  "/* ───── 墨の処理（ink-jazz-installation から書き出し。編集しない） ───── */",
  INK_RUNTIME_JS,
  "",
].join("\n");

/** コメント 1 行に入れても安全な文字列にする */
const oneLine = (text: string) => text.replace(/\s+/g, " ").replace(/\*\//g, "* /").trim();

/** 設定の中身を、項目名のコメント付きで 1 項目 1 行に書く */
const settingsLines = (settings: BrushSettings, indent: string): string[] => {
  const s = sanitizeSettings(settings);
  const lines: string[] = [];
  for (const group of FIELD_GROUPS) {
    lines.push(`${indent}// ${group.title}`);
    for (const c of group.colors ?? []) lines.push(`${indent}${c.key}: ${JSON.stringify(s[c.key])}, // ${c.label}`);
    for (const f of group.fields) {
      const range = `${f.min}〜${f.max}${f.unit ?? ""}`;
      lines.push(`${indent}${f.key}: ${s[f.key]}, // ${f.label}（${range}）`);
    }
  }
  return lines;
};

/** 設定を項目名のコメント付きで JavaScript のオブジェクトとして書く */
export const settingsSource = (settings: BrushSettings): string =>
  ["const SETTINGS = {", ...settingsLines(settings, "  "), "};"].join("\n");

/** 途中で替えた筆も含め、使った筆を順に書く */
export const brushesSource = (brushes: BrushSettings[]): string =>
  [
    "const BRUSHES = [",
    ...brushes.flatMap((b, i) => [`  // 筆 ${i + 1}`, "  {", ...settingsLines(b, "    "), "  },"]),
    "];",
  ].join("\n");

/** 描き上がりを見せるスケッチに共通の、合成・キー操作・画面への収め方 */
const drawingFunctions = (fileName: string) => `function draw() {
  if (!done) done = art.update(deltaTime);
  // 白地に描いた墨の層へ、和紙を乗算で重ねる
  drawingContext.globalCompositeOperation = "source-over";
  drawingContext.drawImage(art.inkCanvas, 0, 0, width, height);
  drawingContext.globalCompositeOperation = "multiply";
  drawingContext.drawImage(art.paperCanvas, 0, 0, width, height);
  drawingContext.globalCompositeOperation = "source-over";
  if (done) noLoop();
}

function keyPressed() {
  if (key === "s" || key === "S") saveCanvas(${JSON.stringify(fileName)}, "png");
  if (key === "r" || key === "R") {
    art.restart();
    done = false;
    loop();
  }
  if (key === "f" || key === "F") {
    art.finish();
    loop();
  }
}

// 紙は原寸で描き、画面には収まるように縮めて見せる
function fitToWindow() {
  const k = Math.min(windowWidth / width, windowHeight / height, 1);
  const canvas = drawingContext.canvas;
  canvas.style.width = width * k + "px";
  canvas.style.height = height * k + "px";
}

function windowResized() {
  fitToWindow();
}`;

/** 曲に合わせて描くスケッチの、曲の再生・合成・キー操作・画面への収め方 */
const musicFunctions = (fileName: string) => `function draw() {
  if (started && !done) {
    // 曲が流れている間は、曲の再生位置に合わせて描く（曲が無い・終わった後は画面の更新の間隔で）
    done = music && !music.paused && !music.ended ? art.syncTo(music.currentTime) : art.update(deltaTime);
  }
  // 白地に描いた墨の層へ、和紙を乗算で重ねる
  drawingContext.globalCompositeOperation = "source-over";
  drawingContext.drawImage(art.inkCanvas, 0, 0, width, height);
  drawingContext.globalCompositeOperation = "multiply";
  drawingContext.drawImage(art.paperCanvas, 0, 0, width, height);
  drawingContext.globalCompositeOperation = "source-over";
  if (!started) {
    // ブラウザは押すまで音を出せないので、押してから曲と一緒に描き始める
    noStroke();
    fill(36, 32, 28, 210);
    rect(0, height * 0.45, width, height * 0.1);
    fill(250, 247, 240);
    textAlign(CENTER, CENTER);
    textSize(height * 0.03);
    text("クリックすると、曲と一緒に描き始めます", width / 2, height / 2);
  }
  if (done) noLoop();
}

/** 曲を頭から流し、最初から描く */
function startWithMusic() {
  started = true;
  done = false;
  art.restart();
  if (music) {
    music.currentTime = 0;
    music.play().catch(() => {});
  }
  loop();
}

function mousePressed() {
  if (!started) startWithMusic();
}

function keyPressed() {
  if (key === "s" || key === "S") saveCanvas(${JSON.stringify(fileName)}, "png");
  if (key === "r" || key === "R" || (key === " " && !started)) startWithMusic();
  if (key === "f" || key === "F") {
    started = true;
    art.finish();
    if (music) music.pause();
    loop();
  }
}

// 紙は原寸で描き、画面には収まるように縮めて見せる
function fitToWindow() {
  const k = Math.min(windowWidth / width, windowHeight / height, 1);
  const canvas = drawingContext.canvas;
  canvas.style.width = width * k + "px";
  canvas.style.height = height * k + "px";
}

function windowResized() {
  fitToWindow();
}`;

/** 筆が即興で描き続ける展示のスケッチ */
export const installationSketch = (options: { name: string; settings: BrushSettings }): string => {
  const name = oneLine(options.name) || "墨と即興";
  return `/*
 * ${name}
 * 墨と即興 ― ink-jazz-installation から書き出した p5.js スケッチ
 *
 * 使い方
 * - p5.js Web Editor: このファイルの中身を、まるごと sketch.js に貼り付けて再生する
 * - 手元で開く: p5.js を読み込む index.html から、この sketch.js を読み込む（index.html には <meta charset="utf-8"> を入れる）
 *
 * 操作
 * - マウスを動かすと、人の気配で筆が乱れて躊躇する。止まると静けさが戻る
 * - S キー: 画像（PNG）を保存 / C キー: 和紙を真っさらに戻す
 *
 * 音は入っていません。筆の勢いは、音の代わりにノイズでゆるやかに揺らしています。
 */

// 筆の設定。エディタで調整した値。数値を変えると筆が変わる（範囲外の値は範囲内に収める）
${settingsSource(options.settings)}

const FILE_NAME = ${JSON.stringify(name)};

let ink;
let lastMouse = null;

function setup() {
  createCanvas(windowWidth, windowHeight);
  pixelDensity(Math.min(window.devicePixelRatio || 1, 2));
  ink = InkJazz.installation({ settings: SETTINGS, width, height, density: pixelDensity() });
}

function draw() {
  ink.update(deltaTime);
  // 白地に描いた墨の層へ、和紙を乗算で重ねる
  drawingContext.globalCompositeOperation = "source-over";
  drawingContext.drawImage(ink.inkCanvas, 0, 0, width, height);
  drawingContext.globalCompositeOperation = "multiply";
  drawingContext.drawImage(ink.paperCanvas, 0, 0, width, height);
  drawingContext.globalCompositeOperation = "source-over";
}

function mouseMoved() {
  if (lastMouse) ink.move(mouseX - lastMouse.x, mouseY - lastMouse.y);
  lastMouse = { x: mouseX, y: mouseY };
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
  ink.resize(width, height);
}

function keyPressed() {
  if (key === "s" || key === "S") saveCanvas(FILE_NAME, "png");
  if (key === "c" || key === "C") ink.clear();
}

${RUNTIME_BLOCK}`;
};

/** AI が考えた軌跡を一筆ずつなぞるスケッチ。アプリで描いた絵（保存した画像）と同じ絵になる */
export const drawingSketch = (options: {
  drawing: Drawing;
  aspect: Aspect;
  settings: BrushSettings;
  /** 軌跡の座標 1 単位あたりの画素数 */
  unit: number;
  /** 毛並みやにじみの乱数の種 */
  seed: number;
  /** AI の絵の上に手で描き足した加筆（紙の画素の座標）。無ければ null */
  additions?: HandDrawing | null;
  /** 曲に合わせて描いた絵なら、曲のファイル名（sketch.js の隣に置く）と解析 */
  music?: { file: string; analysis: MusicAnalysis } | null;
}): string => {
  const { drawing, unit, seed } = options;
  const music = options.music ?? null;
  const additions = options.additions ?? null;
  const additionStrokes = additions ? additions.strokes.map((s) => `    ${JSON.stringify(s)},`).join("\n") : "";
  const paper = ASPECTS[options.aspect];
  const title = oneLine(drawing.title) || "無題";
  const strokes = drawing.strokes.map((s) => `    ${JSON.stringify(s)},`).join("\n");
  const w = Math.round(paper.width * unit);
  const h = Math.round(paper.height * unit);
  return `/*
 * ${title}
 * ${oneLine(drawing.intent)}
 *
 * 墨と即興 ― AI が考えた筆の軌跡を、選んだ筆でなぞって描く p5.js スケッチ${additions ? "\n * AI の絵を描き終えると、手で描き足した加筆（筆と消しゴム）を描いた順に描き直す。" : ""}
 * アプリで描いた絵と同じ乱数の種・同じ大きさで描くので、描き上がりはアプリで保存した画像と同じになる。
 *
 * 使い方
 * - p5.js Web Editor: このファイルの中身を、まるごと sketch.js に貼り付けて再生する
 * - 手元で開く: p5.js を読み込む index.html から、この sketch.js を読み込む（index.html には <meta charset="utf-8"> を入れる）
 *
 * 操作
 * - S キー: 画像（PNG）を保存 / R キー: 最初から描き直す / F キー: すぐ完成させる${
   music
     ? `
 *
 * 曲に合わせて描く
 * - 曲（${oneLine(music.file)}）を sketch.js と同じ所に置く。HTML 版は曲を埋め込んであるので、そのまま開ける
 * - クリック（またはスペースキー）で、曲と一緒に描き始める。筆画は at（曲の中で描き始める秒）の拍に描き始め、
 *   曲の強い所ほど筆圧が上がる。曲が見つからない時は、曲の時刻どおりに無音で描く`
     : ""
 }
 *
 * 紙は ${w}×${h}px。
 */

// 筆の設定。数値を変えると筆が変わる（範囲外の値は範囲内に収める）
${settingsSource(options.settings)}

// 毛並みやにじみの乱数の種。同じ数なら毎回同じ絵になり、変えると筆致が少し変わる
const SEED = ${seed};

// 紙の大きさ（軌跡の座標の基準）と、座標 1 あたりの画素数
const PAPER = { width: ${paper.width}, height: ${paper.height} };
const UNIT = ${unit};

// 筆の軌跡。描く順に並んだ筆画。points は制御点（x, y, 筆圧 p 0..1）
// speed: slow / medium / fast、ink: wet / normal / dry、ending: harai（払い）/ tome（止め）
const DRAWING = {
  title: ${JSON.stringify(drawing.title)},
  intent: ${JSON.stringify(drawing.intent)},
  strokes: [
${strokes}
  ],
};

${
    additions
      ? `// 加筆に使った筆
${brushesSource(additions.brushes).replace("const BRUSHES", "const ADDITION_BRUSHES")}

// 加筆の筆運び（座標は紙の画素）。筆画ごとに、使った筆（brush: ADDITION_BRUSHES の番号）、乱数の種（seed）、
// 筆を離した時刻（end, ms）と、点の並び [x, y, 置いてからの ms, 筆圧（-1 は筆圧なし）, 音の大きさ] を持つ。
// tool: "eraser" の筆画は消しゴムで、size（直径 px）と softness（縁のぼかし 0..1）の通りに墨を消す
const ADDITIONS = [
${additionStrokes}
];`
      : "const ADDITION_BRUSHES = [];\nconst ADDITIONS = [];"
  }

${
    music
      ? `// 曲。MUSIC_FILE を sketch.js と同じ所に置く（HTML 版は曲を埋め込んである）
const MUSIC_FILE = ${JSON.stringify(music.file)};
// 曲の解析。テンポ（bpm）・最初の拍（beatOffset 秒）・強弱の移り変わり（energy、energyStep 秒ごと）・構成（sections）
const MUSIC = ${JSON.stringify(music.analysis)};

let music = null;
let started = false;
`
      : ""
  }let art;
let done = false;

function setup() {
  createCanvas(Math.round(PAPER.width * UNIT), Math.round(PAPER.height * UNIT));
  pixelDensity(1);
  fitToWindow();
  art = InkJazz.drawing({
    drawing: DRAWING,
    settings: SETTINGS,
    paper: PAPER,
    unit: UNIT,
    seed: SEED,
    additions: ADDITIONS.length ? { width, height, brushes: ADDITION_BRUSHES, strokes: ADDITIONS } : null,${
      music ? "\n    music: MUSIC," : ""
    }
  });${music ? "\n  music = new Audio(window.INK_MUSIC_SRC || MUSIC_FILE);" : ""}
}

${music ? musicFunctions(drawing.title || "ink") : drawingFunctions(drawing.title || "ink")}

${RUNTIME_BLOCK}`;
};

/** エディタで手で描いた絵を、同じ筆・同じ間合いで一筆ずつ描き直すスケッチ */
export const handDrawingSketch = (options: { name: string; drawing: HandDrawing }): string => {
  const { drawing } = options;
  const name = oneLine(options.name) || "手で描いた絵";
  const strokes = drawing.strokes.map((s) => `    ${JSON.stringify(s)},`).join("\n");
  return `/*
 * ${name}
 * 墨と即興 ― エディタで手で描いた絵を、同じ筆・同じ間合いで一筆ずつ描き直す p5.js スケッチ
 *
 * 使い方
 * - p5.js Web Editor: このファイルの中身を、まるごと sketch.js に貼り付けて再生する
 * - 手元で開く: p5.js を読み込む index.html から、この sketch.js を読み込む（index.html には <meta charset="utf-8"> を入れる）
 *
 * 操作
 * - S キー: 画像（PNG）を保存 / R キー: 最初から描き直す / F キー: すぐ完成させる
 *
 * 和紙は ${drawing.width}×${drawing.height}（描いた時の画面の大きさ）。線は消えずに残る。
 */

// 使った筆。途中で筆を替えた時は複数になる。数値を変えると筆が変わる
${brushesSource(drawing.brushes)}

// 筆運びの記録。筆画ごとに、使った筆（brush: BRUSHES の番号）、毛並みの乱数の種（seed）、
// 筆を離した時刻（end, ms）と、点の並び [x, y, 置いてからの ms, 筆圧（-1 は筆圧なし）, 音の大きさ] を持つ。
// tool: "eraser" の筆画は消しゴムで、size（直径 px）と softness（縁のぼかし 0..1）の通りに墨を消す
const STROKES = [
${strokes}
];

let art;
let done = false;

function setup() {
  createCanvas(${drawing.width}, ${drawing.height});
  pixelDensity(Math.min(window.devicePixelRatio || 1, 2));
  fitToWindow();
  art = InkJazz.handDrawing({
    drawing: { width, height, brushes: BRUSHES, strokes: STROKES },
    density: pixelDensity(),
  });
}

${drawingFunctions(name)}

${RUNTIME_BLOCK}`;
};

const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

/** sketch.js を埋め込んだ、そのまま開ける HTML */
export const sketchHtml = (
  title: string,
  sketch: string,
  /** musicSrc: 埋め込む曲の data URL（曲に合わせた絵の時） */
  options: { musicSrc?: string | null } = {},
): string => `<!doctype html>
<html lang="ja">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(oneLine(title))}</title>
    <style>
      html,
      body {
        margin: 0;
        height: 100%;
        overflow: hidden;
        background: #f4f1ea;
      }
      body {
        display: grid;
        place-items: center;
      }
      canvas {
        display: block;
      }
    </style>
    <script src="${P5_CDN}"></script>
  </head>
  <body>${
    options.musicSrc
      ? `
    <script>
      // 曲を埋め込んである（スケッチはこれを流す）
      window.INK_MUSIC_SRC = ${JSON.stringify(options.musicSrc)};
    </script>`
      : ""
  }
    <script>
${sketch.replace(/<\/(script)/gi, "<\\/$1")}
    </script>
  </body>
</html>
`;

/** 書き出すファイル名に使えない文字を除く */
export const safeFileName = (name: string, fallback: string): string =>
  name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim().slice(0, 60) || fallback;
