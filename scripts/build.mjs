import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import * as esbuild from "esbuild";
import { build as viteBuild } from "vite";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const distDir = join(rootDir, "dist");
const jobDir = join(rootDir, "job");

const GZIP_EXTENSIONS = new Set([
  ".html",
  ".css",
  ".js",
  ".svg",
  ".json",
  ".txt",
]);

function walkFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (stat.isFile()) {
      results.push(full);
    }
  }
  return results;
}

async function main() {
  // 1. Build Vite React + Tailwind + ECharts frontend into dist/
  await viteBuild({
    configFile: join(rootDir, "vite.config.ts"),
  });

  // 2. Bundle Node 24 zero-dependency workers into job/*.mjs
  mkdirSync(jobDir, { recursive: true });
  await esbuild.build({
    entryPoints: {
      run: join(rootDir, "worker", "run.ts"),
      traffic: join(rootDir, "worker", "traffic.ts"),
    },
    outdir: jobDir,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    outExtension: { ".js": ".mjs" },
    legalComments: "none",
  });

  // 3. Generate pre-compressed .gz companions for nginx gzip_static on
  let gzCount = 0;
  for (const filePath of walkFiles(distDir)) {
    if (!GZIP_EXTENSIONS.has(extname(filePath))) continue;
    const raw = readFileSync(filePath);
    const compressed = gzipSync(raw, { level: 9 });
    writeFileSync(`${filePath}.gz`, compressed);
    gzCount += 1;
  }

  // 4. Verify required build outputs
  const requiredFiles = [
    join(distDir, "index.html"),
    join(distDir, "index.html.gz"),
    join(distDir, "simulator", "index.html"),
    join(distDir, "simulator", "index.html.gz"),
    join(distDir, "insights", "index.html"),
    join(distDir, "insights", "index.html.gz"),
    join(distDir, "favicon.ico"),
    join(distDir, "favicon.svg"),
    join(distDir, "favicon.svg.gz"),
    join(distDir, "favicon-32.png"),
    join(distDir, "apple-touch-icon.png"),
    join(distDir, "icon-192.png"),
    join(distDir, "icon-512.png"),
    join(distDir, "site.webmanifest"),
    join(distDir, "fonts", "geist-latin-400-normal.woff2"),
    join(distDir, "fonts", "geist-mono-latin-400-normal.woff2"),
    join(jobDir, "run.mjs"),
    join(jobDir, "traffic.mjs"),
  ];
  for (const filePath of requiredFiles) {
    if (!existsSync(filePath)) {
      throw new Error(`Missing required build output: ${filePath}`);
    }
  }

  console.log(
    `build: ok (pre-compressed ${gzCount} assets into .gz companions, bundled job/run.mjs & job/traffic.mjs)`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
