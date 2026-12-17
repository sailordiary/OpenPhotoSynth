import { readFile, writeFile } from "node:fs/promises";
import wabt from "wabt";

const source = new URL(
  "../packages/browser-sfm/matcher-popcount.wat",
  import.meta.url,
);
const output = new URL(
  "../packages/browser-sfm/matcher-popcount.ts",
  import.meta.url,
);
const compiler = await wabt();
const module = compiler.parseWat(
  "matcher-popcount.wat",
  await readFile(source, "utf8"),
);
try {
  module.validate();
  const { buffer } = module.toBinary({});
  const base64 = Buffer.from(buffer).toString("base64");
  await writeFile(
    output,
    `// Generated from matcher-popcount.wat by scripts/build_browser_matcher_wasm.mjs.
export const matcherPopcount =
  "${base64}";
`,
  );
} finally {
  module.destroy();
}
