import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "vite";

const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "k2ytm-test-"));
try {
  await build({
    configFile: false,
    logLevel: "silent",
    build: {
      outDir,
      emptyOutDir: true,
      target: "node22",
      lib: {
        entry: path.resolve("tests/frontend.test.ts"),
        formats: ["es"],
        fileName: () => "frontend.test.mjs",
      },
      rollupOptions: {
        external: [/^node:/],
      },
    },
  });
  execFileSync(
    process.execPath,
    ["--test", path.join(outDir, "frontend.test.mjs")],
    { stdio: "inherit" },
  );
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
