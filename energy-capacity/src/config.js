import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Tiny .env loader (no dotenv dependency); real environment variables win.
const envPath = fileURLToPath(new URL("../.env", import.meta.url));
try {
  const raw = readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
} catch {
  // No .env file: rely on the real environment.
}

const defaultXlsx = fileURLToPath(new URL("../../energy.xlsx", import.meta.url));

export const config = {
  baseUrl: (process.env.GEM_BASE_URL || "https://gemapi.bullshot.io").replace(/\/+$/, ""),
  /** Local sheet. Defaults to energy.xlsx at the repo root. */
  walletsFile: process.env.WALLETS_FILE
    ? resolve(process.env.WALLETS_FILE)
    : defaultXlsx,
  concurrency: Math.max(1, Number(process.env.CONCURRENCY || 3)),
  retries: Math.max(0, Number(process.env.AUTH_RETRIES || 3)),
};
