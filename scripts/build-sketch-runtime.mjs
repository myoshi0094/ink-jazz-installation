import { writeFile } from "node:fs/promises";
import { RUNTIME_OUT, bundleRuntime, generatedModule } from "./sketch-runtime.mjs";

const code = await bundleRuntime();
await writeFile(RUNTIME_OUT, generatedModule(code));
console.log(`wrote ${RUNTIME_OUT} (${(code.length / 1024).toFixed(1)} KB)`);
