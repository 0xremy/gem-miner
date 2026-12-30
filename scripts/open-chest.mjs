#!/usr/bin/env node
import { loadWallets } from "../src/wallets.js";
import { getRewards, openMysteryChest, describePrize, cashOf } from "../src/features/wheel.js";
import { addCashUsd } from "../src/cash-total.js";

const wanted = process.argv.slice(2);
if (wanted.length === 0) {
  console.error("usage: node scripts/open-chest.mjs <label> [...]");
  process.exit(1);
}

const wallets = await loadWallets({ quiet: true, fresh: true });
const stamp = () => new Date().toLocaleTimeString("en-GB", { hour12: false });
const detailOf = (error) => {
  const body = error?.body;
  const d = typeof body === "string" ? body.slice(0, 200) : body?.error || body?.message || (body ? JSON.stringify(body) : "");
  return d ? `${error.message} — ${d}` : error.message;
};

for (const label of wanted) {
  const wallet = wallets.find((w) => String(w.label).toUpperCase() === label.toUpperCase());
  if (!wallet) {
    console.log(`${stamp()} ${label}: not found in the wallet sheet`);
    continue;
  }
  console.log(`${stamp()} ${label} (${wallet.walletAddress.slice(0, 6)}…${wallet.walletAddress.slice(-4)}) via ${wallet.proxy?.label ?? "direct IP"}`);

  try {
    const before = await getRewards(wallet, { verbose: false });
    console.log(`  rewards before: balanceUsd=${before.balanceUsd}, mysteryChests=${before.mysteryChests}`);
  } catch (error) {
    console.log(`  rewards before failed: ${detailOf(error)}`);
  }

  try {
    const opened = await openMysteryChest(wallet, { verbose: false, autoCaptcha: true });
    const prize = opened?.body?.prize ?? opened?.body ?? null;
    console.log(`  chest opened: ${describePrize(prize)}  (raw: ${JSON.stringify(prize)})`);
    const cash = cashOf(prize);
    if (cash > 0) {
      const total = addCashUsd(cash);
      console.log(`  cash +$${cash.toFixed(2)} → total earned $${total.toFixed(2)}`);
    }
  } catch (error) {
    const status = error?.status ? `HTTP ${error.status} ` : "";
    console.log(`  chest open failed: ${status}${detailOf(error)}`);
  }

  try {
    const after = await getRewards(wallet, { verbose: false });
    console.log(`  rewards after: balanceUsd=${after.balanceUsd}, mysteryChests=${after.mysteryChests}`);
  } catch (error) {
    console.log(`  rewards after failed: ${detailOf(error)}`);
  }
}
