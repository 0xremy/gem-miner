import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Running total of cash won across the whole wallet list, in USD. It is saved
 * to data/cash.json so it adds up across runs and survives a restart, instead
 * of summing only the wallets of the last cycle.
 */
const cashPath = fileURLToPath(new URL("../data/cash.json", import.meta.url));

const round = (usd) => Math.round(usd * 100) / 100;

export function readCashTotalUsd() {
  try {
    const parsed = JSON.parse(readFileSync(cashPath, "utf8"));
    const usd = Number(parsed.totalUsd);
    return Number.isFinite(usd) && usd > 0 ? round(usd) : 0;
  } catch {
    // no file yet
    return 0;
  }
}

/** Adds a cash win to the saved total and returns the new total. */
export function addCashUsd(amount, { log } = {}) {
  const usd = Number(amount);
  if (!Number.isFinite(usd) || usd <= 0) return readCashTotalUsd();
  const total = round(readCashTotalUsd() + usd);
  try {
    mkdirSync(dirname(cashPath), { recursive: true });
    writeFileSync(cashPath, `${JSON.stringify({ totalUsd: total }, null, 2)}\n`);
  } catch (error) {
    log?.(`could not save cash total: ${error.message}`, "bad");
  }
  return total;
}
