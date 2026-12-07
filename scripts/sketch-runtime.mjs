// 書き出す p5.js スケッチに入れる墨の処理を、1 つの JavaScript に束ねる
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
export const RUNTIME_ENTRY = `${root}src/lib/ink/sketch/runtime.ts`;
export const RUNTIME_OUT = `${root}src/lib/ink/sketch/runtime.generated.ts`;

/** 束ねた JavaScript */
export const bundleRuntime = async () => {
  const result = await build({
    entryPoints: [RUNTIME_ENTRY],
    bundle: true,
    write: false,
    format: "iife",
    target: "es2020",
    minify: true,
    legalComments: "none",
  });
  return result.outputFiles[0].text.trim();
};

/** runtime.generated.ts の中身 */
export const generatedModule = (code) =>
  [
    "// このファイルは scripts/build-sketch-runtime.mjs が生成する。手で編集しない。",
    "// 筆の処理を変えたら `npm run build:sketch-runtime` で作り直す。",
    "",
    `export const INK_RUNTIME_JS = ${JSON.stringify(code)};`,
    "",
  ].join("\n");
