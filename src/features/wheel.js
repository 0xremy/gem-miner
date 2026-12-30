import { request } from "../http.js";
import { solveCaptcha } from "./captcha.js";

/**
 * Daily reward wheel and rewards page.
 *
 *   GET  /api/rewards                       → { balanceUsd, mysteryChests, prizes, history, ... }
 *   GET  /api/rewards/wheel                 → { canSpin, spunToday, goal: { done, total }, resetSeconds, slices }
 *   POST /api/rewards/wheel/spin            {} → { sliceId, prize }
 *   POST /api/rewards/mystery-chests/open   {} → { prize }
 *
 * The spin and the chest open can answer 403 CAPTCHA_REQUIRED (scopes "wheel"
 * and "chest"); the Quick Security Check is solved locally and the call is
 * retried once.
 */
export async function getWheel(wallet, { verbose = true } = {}) {
  const { body } = await request({ method: "GET", path: "/api/rewards/wheel", wallet, verbose });
  return body ?? {};
}

/** Reward balance for one wallet: { balanceUsd, mysteryChests, prizes, ... }. */
export async function getRewards(wallet, { verbose = true } = {}) {
  const { body } = await request({ method: "GET", path: "/api/rewards", wallet, verbose });
  return body ?? {};
}

/** POST with the local captcha fallback shared by the wheel spin and the chest open. */
async function postWithCaptcha(path, defaultScope, wallet, { verbose, autoCaptcha }) {
  const call = () =>
    request({
      method: "POST",
      path,
      payload: {},
      wallet,
      verbose,
    });
  try {
    return await call();
  } catch (error) {
    const needsCaptcha =
      error?.body?.code === "CAPTCHA_REQUIRED" || error?.body?.captchaRequired === true;
    if (!autoCaptcha || !needsCaptcha) throw error;
    const scope = error.body?.scope ?? defaultScope;
    await solveCaptcha(wallet, { scope, verbose });
    return call();
  }
}

/** Opens one Mystery Chest won on the wheel; the server picks the prize. */
export async function openMysteryChest(wallet, { verbose = true, autoCaptcha = true } = {}) {
  return postWithCaptcha("/api/rewards/mystery-chests/open", "chest", wallet, { verbose, autoCaptcha });
}

export async function spinWheel(wallet, { verbose = true, autoCaptcha = true } = {}) {
  return postWithCaptcha("/api/rewards/wheel/spin", "wheel", wallet, { verbose, autoCaptcha });
}

/** Cash value of a prize in USD, or 0 when the prize is not cash. */
export function cashOf(prize, sliceId) {
  const kind = prize?.kind ?? sliceId ?? null;
  if (kind !== "cash") return 0;
  const usd = Number(prize?.amountUsd ?? prize?.usd ?? prize?.amount ?? prize?.cash ?? 0);
  return Number.isFinite(usd) && usd > 0 ? usd : 0;
}

/** True when a wheel spin won a Mystery Chest instead of GEMS, energy or cash. */
export function isChestPrize(prize, sliceId) {
  return prize?.kind === "mystery_chest" || sliceId === "mystery-chest" || sliceId === "chest";
}

/** Prize text from a spin or chest result, e.g. "150 GEMS", "+40 energy", "$1.25 cash". */
export function describePrize(prize, sliceId) {
  if (prize?.label) return prize.label;
  const kind = prize?.kind ?? sliceId ?? null;
  if (kind === "cash") {
    const usd = prize?.amountUsd ?? prize?.usd ?? prize?.amount ?? prize?.cash;
    if (usd != null) return `$${usd} cash`;
  }
  if (kind === "gems") {
    const gems = prize?.amount ?? prize?.gems;
    if (gems != null) return `${gems} GEMS`;
  }
  if (kind === "energy") {
    const energy = prize?.amount ?? prize?.energy;
    if (energy != null) return `${energy} energy`;
  }
  if (kind === "mystery_chest") {
    const count = Number(prize?.amount ?? 0);
    return `Mystery Chest${count > 1 ? ` ×${count}` : ""}`;
  }
  if (prize?.name) return `${prize.name}${prize.amount ? ` ×${prize.amount}` : ""}`;
  const amount = prize?.amount ?? prize?.gems ?? prize?.energy ?? prize?.usd ?? prize?.cash;
  if (sliceId === "gems" && amount != null) return `${amount} GEMS`;
  if (sliceId === "energy" && amount != null) return `${amount} energy`;
  if (sliceId === "cash" && amount != null) return `$${amount} cash`;
  if (amount != null && sliceId) return `${amount}x ${sliceId}`;
  return sliceId ?? "unknown prize";
}

/**
 * Spin the wheel only when the daily goal has unlocked it and it has not been
 * spun today. Returns { spun: false } when there is nothing to do.
 */
export async function spinIfAvailable(wallet, { verbose = true, autoCaptcha = true } = {}) {
  const wheel = await getWheel(wallet, { verbose: false });
  if (!wheel.canSpin || wheel.spunToday) {
    return { spun: false, wheel, goal: wheel.goal ?? null };
  }
  // Balance before the spin, so the cash earned is the rise in balanceUsd.
  let balanceBefore = null;
  try {
    const before = await getRewards(wallet, { verbose: false });
    balanceBefore = typeof before.balanceUsd === "number" ? before.balanceUsd : null;
  } catch {
    // Use the prize amount below as a fallback.
  }

  const { body } = await spinWheel(wallet, { verbose, autoCaptcha });
  const result = body ?? {};
  const sliceId = result.sliceId ?? null;
  const prize = result.prize ?? null;
  const out = {
    spun: true,
    sliceId,
    prize,
    label: describePrize(prize, sliceId),
    cashUsd: cashOf(prize, sliceId),
    balanceUsd: null,
    chest: null,
    wheel,
  };

  // A Mystery Chest won on the wheel is opened right away (captcha scope "chest").
  if (isChestPrize(prize, sliceId)) {
    try {
      const opened = await openMysteryChest(wallet, { verbose, autoCaptcha });
      const chestPrize = opened?.body?.prize ?? opened?.body ?? null;
      out.chest = { prize: chestPrize, label: describePrize(chestPrize), cashUsd: cashOf(chestPrize) };
    } catch (error) {
      const detail = error?.body?.error || error?.body?.message;
      out.chest = { error: detail ? `${error.message} — ${detail}` : error.message, cashUsd: 0 };
    }
  }

  // Read /api/rewards after the spin / chest open. The rise in balanceUsd is
  // the cash earned now; the prize amount is only a fallback.
  try {
    const after = await getRewards(wallet, { verbose: false });
    if (typeof after.balanceUsd === "number") {
      out.balanceUsd = after.balanceUsd;
      if (balanceBefore !== null) {
        const rise = Math.round((after.balanceUsd - balanceBefore) * 100) / 100;
        out.cashUsd = rise > 0 ? rise : 0;
      }
    }
  } catch {
    // Keep the prize-based cashUsd as a fallback.
  }

  return out;
}
