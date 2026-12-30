#!/usr/bin/env node
import { config } from "./config.js";
import { createClient } from "./api.js";
import { readXlsx } from "./sheet.js";
import { parseProxy } from "./proxy.js";
import { upgradeEnergy } from "./energy.js";

const USAGE = `
Usage: node src/index.js [options]

  --dry-run            read balances only; buy nothing
  --file <path>        xlsx file to read (default: ../energy.xlsx)
  --only <address>     only this wallet (comma-separated allowed)
  --limit <n>          stop after n wallets
  --no-proxy           ignore the sheet's Proxy column
  --concurrency <n>    parallel wallets (default ${config.concurrency})
`;

function parseArgs(argv) {
  const args = {
    dryRun: false,
    file: config.walletsFile,
    only: null,
    noProxy: false,
    limit: Infinity,
    concurrency: config.concurrency,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} needs a value`);
      i += 1;
      return value;
    };
    if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--file") args.file = next();
    else if (arg === "--only") {
      args.only = new Set(
        next()
          .split(",")
          .map((value) => value.trim().toLowerCase())
          .filter(Boolean),
      );
    } else if (arg === "--no-proxy") args.noProxy = true;
    else if (arg === "--limit") args.limit = Number(next());
    else if (arg === "--concurrency") args.concurrency = Math.max(1, Number(next()));
    else if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    } else throw new Error(`unknown option ${arg}\n${USAGE}`);
  }
  return args;
}

async function mapPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

const gems = (n) => Math.round(n).toLocaleString("en-US");

function reportLine(entry) {
  const via = entry.proxy ? `, via ${entry.proxy.label}` : "";
  if (entry.error) {
    const hint = entry.error.status === 401 ? " (token expired)" : "";
    console.log(`✗ ${entry.name} ${entry.address}: ${entry.error.message}${hint}`);
    return;
  }
  const capacity = `energy ${gems(entry.startCapacity)} → ${gems(entry.endCapacity)}`;
  const money = `gems ${gems(entry.startGems)} → ${gems(entry.endGems)}${via}`;
  if (entry.buyError) {
    console.log(
      `✗ ${entry.name} ${entry.address}: ${entry.buyError} (${entry.bought} bought, ${capacity}, ${money})`,
    );
  } else if (entry.dryRun) {
    console.log(
      `· ${entry.name} ${entry.address}: ${capacity}, ${money} — next cost is only known by buying`,
    );
  } else if (entry.bought > 0) {
    const next = entry.nextPrice ? `, next level costs ${gems(entry.nextPrice)}` : "";
    console.log(
      `✓ ${entry.name} ${entry.address}: ${entry.bought}× energy (+${gems(
        Math.round(entry.endCapacity - entry.startCapacity),
      )} capacity), ${capacity}, ${money}${next}`,
    );
  } else if (entry.atMax) {
    console.log(`= ${entry.name} ${entry.address}: energy at max (${capacity}), ${money}`);
  } else {
    const wanted = entry.nextPrice ? `costs ${gems(entry.nextPrice)} gems, ` : "";
    console.log(
      `⚠ ${entry.name} ${entry.address}: cannot afford the next energy level (${wanted}${capacity}), ${money}`,
    );
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { sheet, wallets } = await readXlsx(args.file);
  console.log(`file: ${args.file} (tab "${sheet}"), ${wallets.length} wallet(s)`);

  let selected = wallets;
  if (args.only) selected = selected.filter((wallet) => args.only.has(wallet.address));
  if (selected.length === 0) throw new Error("no wallet rows matched");
  const batch = selected.slice(0, args.limit);
  console.log(`wallets: ${batch.length}${args.only ? "" : ` of ${selected.length}`}`);
  if (args.dryRun) console.log("dry run: balances are read, no gems are spent");
  console.log(
    "endpoint: POST /api/upgrades/energy_capacity — buy until the API refuses; prices are read live\n",
  );

  const outcome = await mapPool(batch, args.concurrency, async (wallet) => {
    let proxy = null;
    let entry;
    try {
      if (!wallet.token) throw new Error("no token in the row");
      proxy = args.noProxy ? null : parseProxy(wallet.proxy);
      const client = createClient({ token: wallet.token, address: wallet.address, proxy });
      const record = await upgradeEnergy({
        name: wallet.name,
        address: wallet.address,
        client,
        dryRun: args.dryRun,
      });
      entry = { ...record, proxy };
    } catch (error) {
      entry = { name: wallet.name, address: wallet.address, proxy, error };
    }
    reportLine(entry);
    return entry;
  });

  const done = outcome.filter((entry) => !entry.error);
  const failed = outcome.filter((entry) => entry.error || entry.buyError);
  const bought = done.reduce((sum, entry) => sum + entry.bought, 0);
  const spent = done.reduce((sum, entry) => sum + Math.max(0, entry.startGems - entry.endGems), 0);
  const upgraded = done.filter((entry) => entry.bought > 0);

  if (args.dryRun) {
    console.log(
      `\ndry run: balances read for ${done.length}/${batch.length} wallet(s), nothing bought — ${failed.length} failed`,
    );
  } else {
    const refused = done.filter((entry) => entry.bought === 0 && !entry.atMax && !entry.buyError).length;
    console.log(
      `\nbought ${bought} energy upgrade(s) for ${upgraded.length}/${batch.length} wallet(s), ${gems(spent)} gems spent — ` +
        `${done.filter((entry) => entry.atMax).length} at max, ${refused} cannot afford, ${failed.length} failed`,
    );
  }
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`\n${error.message}`);
  process.exitCode = 1;
});
