import { promises as fs } from "node:fs";
import path from "node:path";

async function walkFiles(dir, ext) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(fullPath, ext)));
    } else if (entry.isFile() && fullPath.endsWith(ext)) {
      files.push(fullPath);
    }
  }
  return files;
}

async function hoistUseClientDirective(dir) {
  const files = await walkFiles(dir, ".js");
  for (const file of files) {
    const content = await fs.readFile(file, "utf8");
    const match = content.match(
      /^("use strict";\r?\n)(["']use client["'];?\r?\n)/
    );
    if (match) {
      const updated = `${match[2]}${match[1]}${content.slice(match[0].length)}`;
      await fs.writeFile(file, updated, "utf8");
    }
  }
}

async function normalizeEsmDts(dir) {
  const files = await walkFiles(dir, ".d.mts");
  for (const file of files) {
    const content = await fs.readFile(file, "utf8");
    const rewritten = content.replace(
      /(['"])(\.{1,2}\/[^'"]+)\.mjs\1/g,
      "$1$2.js$1"
    );
    const target = file.replace(/\.d\.mts$/, ".d.ts");
    await fs.writeFile(target, rewritten, "utf8");
    await fs.unlink(file);
  }
}

async function assertUseClientAtTop(filePath) {
  const content = await fs.readFile(filePath, "utf8");
  if (!/^["']use client["'];?/.test(content)) {
    throw new Error(`Expected "use client" on line 1 of ${filePath}`);
  }
}

async function main() {
  const esmDir = path.join("dist", "esm");
  const cjsDir = path.join("dist", "cjs");

  await normalizeEsmDts(esmDir);
  await hoistUseClientDirective(cjsDir);

  await fs.writeFile(
    path.join(esmDir, "package.json"),
    '{\n  "type": "module"\n}\n',
    "utf8"
  );
  await fs.writeFile(
    path.join(cjsDir, "package.json"),
    '{\n  "type": "commonjs"\n}\n',
    "utf8"
  );

  for (const dir of [esmDir, cjsDir]) {
    await assertUseClientAtTop(path.join(dir, "e-s-client-component.js"));
    await assertUseClientAtTop(path.join(dir, "error-boundary.js"));
    await assertUseClientAtTop(path.join(dir, "timeout-fallback.js"));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
