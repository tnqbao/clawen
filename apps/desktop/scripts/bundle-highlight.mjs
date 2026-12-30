import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

const source = "node_modules/@highlightjs/cdn-assets";
const output = "frontend/chat/vendor";
const assets = {
  "highlight.min.js": "highlight.min.js",
  "powershell.min.js": "languages/powershell.min.js",
  "dockerfile.min.js": "languages/dockerfile.min.js",
  "highlight-LICENSE.txt": "LICENSE",
};

await mkdir(output, { recursive: true });

await Promise.all(
  Object.entries(assets).map(([name, path]) => copyFile(join(source, path), join(output, name))),
);
