#!/usr/bin/env node
// 取**预编译的 wasm**（网页版简谱引擎 / .jcx 编解码 / 可选 OMR），这样**不装 Rust 也能 `npm run dev`**。
//
//   npm run fetch:wasm                # 只取简谱引擎那几份（必需，约 8 MB）
//   npm run fetch:wasm -- --with-omr  # 连图片识谱那份（再加约 27 MB）
//   npm run fetch:wasm -- --force     # 已有也重下
//
// 来源是 README 里那个线上站（GitHub Pages）的 `redist/`：它与源码同一次构建产出，
// 版本要和 `package.json` 对得上就别混着用（换了源码版本后重跑一次即可）。
// 产物落在 `public/redist/`，`.gitignore` 已排除，不会误提交。

import { createWriteStream, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { get } from "node:https";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = process.env.DOLCE_REDIST_BASE ?? "https://lodebar2026.github.io/dolce/";
const withOmr = process.argv.includes("--with-omr");
const force = process.argv.includes("--force");

const ENGINE = [
  "dolce_wasm.js",
  "dolce_wasm_bg.wasm",
  "dolce_jcx_wasm.js",
  "dolce_jcx_wasm_bg.wasm",
  "dolce_export_wasm.js", // 导出 PDF 用（`src/editor/pdfexport.ts` 按需载）
  "dolce_export_wasm_bg.wasm",
].map((f) => `redist/dolce/${f}`);
const OMR = [
  "dolce_omr_wasm.js",
  "dolce_omr_wasm_bg.wasm",
  "dolce_omr_wasm_relaxed.js",
  "dolce_omr_wasm_relaxed_bg.wasm",
  "pdfium.js",
  "pdfium.wasm",
].map((f) => `redist/omr/${f}`);

const files = withOmr ? [...ENGINE, ...OMR] : ENGINE;
const MAX_TRY = 6;
// 半截文件不能落在 public/ 里：vite 会把 public/ 整个拷进打包产物，`.part` 会跟着发到线上。
// 暂存放 out/（不入库、也不进 dist），下完再改名进 public/redist/。
const stage = join(root, "out/redist-part");

/** 一趟传输：从 `.part` 现有长度续传（Range），返回实际写下的字节数。
 *  大文件在慢网上会卡住几十秒不动，靠空闲超时中断后再来一趟，比一趟等到底可靠。 */
function transfer(rel, tmp) {
  const have = existsSync(tmp) ? statSync(tmp).size : 0;
  return new Promise((resolve, reject) => {
    const req = get(new URL(rel, BASE), { headers: have ? { Range: `bytes=${have}-` } : {} }, (res) => {
      const code = res.statusCode ?? 0;
      if (code === 416 && have > 0) {
        // 服务器说这段范围已经给完了：`.part` 其实是完整的
        res.resume();
        resolve({ done: true });
        return;
      }
      if (code !== 200 && code !== 206) {
        res.resume();
        reject(new Error(`HTTP ${code}`));
        return;
      }
      const resumed = code === 206 && have > 0;
      const total = Number(res.headers["content-length"] ?? 0) + (resumed ? have : 0);
      let got = resumed ? have : 0;
      let lastPct = -10;
      const ws = createWriteStream(tmp, { flags: resumed ? "a" : "w" });
      res.on("data", (c) => {
        got += c.length;
        const pct = total ? Math.floor((got / total) * 100) : 0;
        if (pct >= lastPct + 20) {
          lastPct = pct;
          process.stdout.write(`\r  ↓ ${rel} ${total ? `${pct}%` : `${(got / 1048576).toFixed(1)} MB`}   `);
        }
      });
      res.on("error", reject);
      res.pipe(ws);
      ws.on("error", reject);
      ws.on("finish", () => {
        process.stdout.write("\n");
        resolve({ done: !total || got >= total, got, total });
      });
    });
    req.on("error", reject);
    // 大文件慢：不设总超时，只设空闲超时（120 s 一个字节都没来就重来一趟）
    req.setTimeout(120000, () => req.destroy(new Error("连接超时")));
  });
}

/** 一个文件：先写暂存的 `.part`，完整了再改名进 `public/`。
 *  中断了就带着已有的半截文件续传，最多 MAX_TRY 趟。 */
async function download(rel) {
  const dest = join(root, "public", rel);
  if (!force && existsSync(dest) && statSync(dest).size > 0) {
    console.log(`  = ${rel}（已有，跳过）`);
    return;
  }
  mkdirSync(dirname(dest), { recursive: true });
  // 早版本把半截文件写在 `public/x.wasm.part` 里：有就接着用它，下完一起清掉，免得跟着打包发出去
  const legacy = `${dest}.part`;
  const tmp = existsSync(join(stage, rel)) || !existsSync(legacy) ? join(stage, rel) : legacy;
  mkdirSync(dirname(tmp), { recursive: true });
  for (let attempt = 1; attempt <= MAX_TRY; attempt++) {
    try {
      const r = await transfer(rel, tmp);
      if (r.done) {
        renameSync(tmp, dest);
        return;
      }
      console.log(`  … ${rel} 中断在 ${(r.got / 1048576).toFixed(1)}/${(r.total / 1048576).toFixed(1)} MB，续传`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (attempt === MAX_TRY) throw new Error(`${msg}（试了 ${MAX_TRY} 趟）`);
      console.log(`  … ${rel} ${msg}，续传（第 ${attempt + 1} 趟）`);
    }
  }
}

console.log(`从 ${BASE} 取 wasm（${files.length} 个文件）`);
const bad = []; // 缺了就起不来的（简谱引擎那几份）
const softBad = []; // 只影响某一项功能的（识谱）
for (const rel of files) {
  try {
    await download(rel);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    (rel.startsWith("redist/omr/") ? softBad : bad).push(rel);
    console.log(`  ✗ ${rel}: ${msg}`);
  }
}
const hint = "（.part 留着，重跑会接着下；也可以换源：DOLCE_REDIST_BASE=<别的站> npm run fetch:wasm）";
if (bad.length) {
  console.log(`\n✗ ${bad.length} 个必需文件没取到${hint}`);
  process.exit(1);
}
if (softBad.length) {
  // 识谱缺一份也还能用（缺 relaxed 那份还有普通那份，反之亦然），只是某些浏览器 / PDF 用不了
  console.log(`\n! 识谱缺 ${softBad.length} 个：${softBad.map((f) => f.replace("redist/omr/", "")).join("、")}${hint}`);
  console.log("  编辑器本身能跑，图片 / PDF 识谱会缺一份实现。");
  process.exit(0);
}
console.log(`\n✓ 好了：public/redist/ 下已就位，直接 npm run dev`);
