#!/usr/bin/env node
import { readXWorkbook, checkAndLinkX } from "../src/features/x-link.js";
import { request } from "../src/http.js";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const stamp = () => new Date().toLocaleTimeString("en-GB", { hour12: false });

const isCloudflareBlock = (error) =>
  error?.status === 403 && typeof error.body === "string" && /cloudflare|blocked/i.test(error.body);

async function apiReachable() {
  try {
    await request({
      method: "GET",
      path: "/api/captcha/challenge",
      query: { scope: "quest" },
      wallet: { label: "probe", walletAddress: "", token: "probe", proxy: null },
      verbose: false,
    });
    return true;
  } catch (error) {
    if (isCloudflareBlock(error)) return false;
    // Any JSON error means Cloudflare let us through.
    return typeof error?.body !== "string";
  }
}

// Wait until the Cloudflare IP block clears (check every 60 s for up to 2 h).
async function waitForApi(deadlineMs = 2 * 60 * 60 * 1000) {
  const until = Date.now() + deadlineMs;
  for (let attempt = 1; Date.now() < until; attempt += 1) {
    if (await apiReachable()) return true;
    console.log(`${stamp()} API still blocked by Cloudflare (check ${attempt}), waiting 60 s…`);
    await sleep(60000);
  }
  return false;
}

const retryRows = [140, 301, 302, 303, 304, 305, 306, 307, 308, 309, 310, 311];

const rows = await readXWorkbook("x.xlsx");
const queue = rows.filter((r) => retryRows.includes(r.row));
const counts = { linked: 0, already: 0, mismatch: 0, skipped: 0, error: 0 };

if (!(await waitForApi())) {
  console.error("Gave up: API stayed blocked for 2 hours.");
  process.exit(1);
}
console.log(`${stamp()} API reachable — retrying ${queue.length} failed rows`);

for (let i = 0; i < queue.length; i += 1) {
  const row = queue[i];
  const label = `${row.name} ${short(row.address)}`;
  const outcome = await checkAndLinkX(row);
  counts[outcome.status] = (counts[outcome.status] ?? 0) + 1;
  if (outcome.status === "linked") console.log(`${stamp()} row ${row.row} ${label} @${row.handle}: LINKED`);
  else if (outcome.status === "already") console.log(`${stamp()} row ${row.row} ${label} @${row.handle}: already linked`);
  else if (outcome.status === "mismatch") console.log(`${stamp()} row ${row.row} ${label} @${row.handle}: linked to @${outcome.linked} — skipped`);
  else if (outcome.status === "skipped") console.log(`${stamp()} row ${row.row} ${label}: skipped — ${outcome.reason}`);
  else console.log(`${stamp()} row ${row.row} ${label} @${row.handle}: ERROR — ${outcome.reason.split("\n")[0]}`);
  if (i < queue.length - 1) await sleep(2500);
}
console.log(`\nsummary: ${counts.linked} linked, ${counts.already} already, ${counts.mismatch} mismatch, ${counts.skipped} skipped, ${counts.error} error`);
