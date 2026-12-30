import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

const output = "frontend/terminal/vendor";

const assets = {
  "xterm.js": "@xterm/xterm/lib/xterm.js",
  "xterm.css": "@xterm/xterm/css/xterm.css",
  "xterm-LICENSE": "@xterm/xterm/LICENSE",
  "addon-fit.js": "@xterm/addon-fit/lib/addon-fit.js",
  "addon-fit-LICENSE": "@xterm/addon-fit/LICENSE",
};

await mkdir(output, { recursive: true });

await Promise.all(
  Object.entries(assets).map(([name, source]) =>
    copyFile(join("node_modules", source), join(output, name)),
  ),
);
