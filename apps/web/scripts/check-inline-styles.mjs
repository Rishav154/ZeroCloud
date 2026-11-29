import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const sourceRoot = fileURLToPath(new URL("../src/", import.meta.url));
const allowed = new Set();
const violations = [];

async function scan(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await scan(path);
    else if (/\.(tsx|jsx)$/.test(entry.name)) {
      const source = await readFile(path, "utf8");
      if (/\bstyle\s*=\s*(?:\{\{|\{[A-Za-z_$][\w$]*\s*\})/.test(source) && !allowed.has(relative(sourceRoot, path))) {
        violations.push(relative(sourceRoot, path));
      }
    }
  }
}

await scan(sourceRoot);
if (violations.length) {
  console.error(`Inline style props are disallowed: ${violations.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log("No inline style props found in application JSX.");
}
