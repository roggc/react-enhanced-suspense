import { defineConfig } from "tsup";

const ENTRY_FILES = [
  "src/**/*.ts",
  "src/**/*.tsx",
  "!src/**/__tests__/**",
  "!src/**/*.test.ts",
  "!src/**/*.test.tsx",
  "!src/**/*.spec.ts",
  "!src/**/*.spec.tsx",
];

export default defineConfig([
  {
    entry: ENTRY_FILES,
    format: ["esm"],
    outDir: "dist/esm",
    bundle: false,
    dts: true,
    sourcemap: true,
    clean: true,
    target: "es2022",
    outExtension: () => ({ js: ".js" }),
  },
  {
    entry: ENTRY_FILES,
    format: ["cjs"],
    outDir: "dist/cjs",
    bundle: false,
    dts: true,
    sourcemap: true,
    clean: true,
    target: "es2022",
    outExtension: () => ({ js: ".js" }),
  },
]);
