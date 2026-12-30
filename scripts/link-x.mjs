#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { readXWorkbook, checkAndLinkX } from "../src/features/x-link.js";

/**
 * Links X (Twitter) handles to wallets from x.xlsx.
 *
 *   node scripts/link-x.mjs                    → check every row, link missing ones
 *   node scripts/link-x.mjs --dry-run          → check only, change nothing
 *   node scripts/link-x.mjs --only 0x…         → one wallet
 *   node scripts/link-x.mjs --limit 10         → first 10 rows
 *   node scripts/link-x.mjs --delay 500        → pause between wallets (ms)
 */

const USAGE = `
Usage: node scripts/link-x.mjs [options]

  --file <path>     workbook to read (default x.xlsx)
  --only <0x…>      only this wallet address
  --limit <n>       process at most n rows
  --delay <ms>      pause between rows (default 400)
  --dry-run         check accounts but do not link
  --verbose         print every HTTP request and response
  --help, -h        show this help
`;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function parseArgs(argv) {
  const args = { file: "x.xlsx", only: null, limit: Infinity, delay: 400, dryRun: false, verbose: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} needs a value`);
      i += 1;
      return value;
    };
    if (arg === "--file") args.file = next();
    else if (arg === "--only") args.only = next().trim().toLowerCase();
    else if (arg === "--limit") args.limit = Number(next());
    else if (arg === "--delay") args.delay = Math.max(0, Number(next()));
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--verbose") args.verbose = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    } else throw new Error(`unknown option ${arg}\n${USAGE}`);
  }
  return args;
}

const short = (address) => `${address.slice(0, 6)}…${address.slice(-4)}`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const file = resolve(args.file);
  const rows = await readXWorkbook(file);
  const queue = rows
    .filter((row) => !args.only || row.address.trim().toLowerCase() === args.only)
    .slice(0, args.limit);

  if (queue.length === 0) throw new Error(`no wallet rows matched in ${file}`);

  const counts = { linked: 0, already: 0, mismatch: 0, skipped: 0, error: 0, "would-link": 0 };
  console.log(`${queue.length} row(s) from ${file}${args.dryRun ? " (dry run)" : ""}`);

  for (let i = 0; i < queue.length; i += 1) {
    const row = queue[i];
    const label = `${row.name} ${short(row.address)}`;
    const outcome = await checkAndLinkX(row, { dryRun: args.dryRun, verbose: args.verbose });
    counts[outcome.status] = (counts[outcome.status] ?? 0) + 1;

    const tag = `[${i + 1}/${queue.length}]`;
    if (outcome.status === "linked") {
      console.log(`${tag} ${label} @${row.handle}: LINKED`);
    } else if (outcome.status === "already") {
      console.log(`${tag} ${label} @${row.handle}: already linked — skipped`);
    } else if (outcome.status === "mismatch") {
      console.log(`${tag} ${label} @${row.handle}: linked to @${outcome.linked} — skipped`);
    } else if (outcome.status === "would-link") {
      console.log(`${tag} ${label} @${row.handle}: not linked — would link`);
    } else if (outcome.status === "skipped") {
      console.log(`${tag} ${label}: skipped — ${outcome.reason}`);
    } else {
      console.log(`${tag} ${label} @${row.handle}: ERROR — ${outcome.reason}`);
    }

    if (i < queue.length - 1 && args.delay > 0) await sleep(args.delay);
  }

  console.log(
    `\nsummary: ${counts.linked} linked, ${counts.already} already linked, ` +
      `${counts["would-link"]} would link, ${counts.mismatch} mismatch, ` +
      `${counts.skipped} skipped, ${counts.error} error`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
