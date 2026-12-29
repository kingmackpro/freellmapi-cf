#!/usr/bin/env node
/**
 * First-pass Worker compatibility inventory.
 *
 * Scans source files for runtime-sensitive imports and globals. This is a
 * heuristic inventory, not a proof that a dependency is Worker-compatible.
 * Run from the repository root:
 *   node cloudflare/scripts/audit-runtime.mjs
 */
import fs from "node:fs";
import path from "node:path";

const ROOTS = ["server/src", "shared/src"];
const EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);
const RULES = [
  ["node-builtin-import", /(?:from\s*|import\s*\(|require\s*\()\s*["']node:([^"']+)["']/g],
  ["fs-import", /(?:from\s*|import\s*\(|require\s*\()\s*["'](?:node:)?fs(?:\/promises)?["']/g],
  ["process-global", /\bprocess\.(?:env|cwd|exit|on|once|platform|arch|pid|memoryUsage)\b/g],
  ["filesystem-global", /\b(?:readFileSync|writeFileSync|existsSync|mkdirSync|createReadStream|createWriteStream|statSync|readdirSync|unlinkSync|renameSync)\s*\(/g],
  ["timer-global", /\b(?:setInterval|setTimeout|clearInterval|clearTimeout)\s*\(/g],
  ["sqlite-driver", /\b(?:better-sqlite3|DatabaseSync|node:sqlite)\b/g],
  ["native-image", /(?:from\s*|import\s*\(|require\s*\()\s*["']sharp["']/g],
  ["node-network-agent", /(?:from\s*|import\s*\(|require\s*\()\s*["'](?:undici|socks-proxy-agent|https-proxy-agent|http-proxy-agent)["']/g],
  ["node-stream", /(?:from\s*|import\s*\(|require\s*\()\s*["'](?:node:)?stream(?:\/promises)?["']/g],
  ["child-process", /(?:from\s*|import\s*\(|require\s*\()\s*["'](?:node:)?child_process["']/g],
  ["async-local-storage", /\bAsyncLocalStorage\b/g],
];

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return EXTENSIONS.has(path.extname(entry.name)) ? [full] : [];
  });
}

const findings = [];
for (const root of ROOTS) {
  for (const file of walk(root)) {
    const source = fs.readFileSync(file, "utf8");
    const lines = source.split(/\r?\n/);
    for (const [rule, pattern] of RULES) {
      pattern.lastIndex = 0;
      for (let match; (match = pattern.exec(source));) {
        const before = source.slice(0, match.index);
        const line = before.split("\n").length;
        findings.push({
          rule,
          file: file.replaceAll(path.sep, "/"),
          line,
          excerpt: (lines[line - 1] ?? "").trim().slice(0, 220),
        });
      }
    }
  }
}

const counts = Object.fromEntries(
  [...new Set(RULES.map(([rule]) => rule))].map((rule) => [
    rule,
    findings.filter((item) => item.rule === rule).length,
  ]),
);
console.log(JSON.stringify({
  roots: ROOTS,
  scannedFiles: ROOTS.reduce((sum, root) => sum + walk(root).length, 0),
  totalFindings: findings.length,
  counts,
  findings,
}, null, 2));
