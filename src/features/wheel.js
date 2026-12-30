import { request } from "../http.js";
import { solveCaptcha } from "./captcha.js";

/**
 * Daily reward wheel.
 *
 *   GET  /api/rewards/wheel       → { canSpin, spunToday, goal: { done, total }, resetSeconds, slices }
 *   POST /api/rewards/wheel/spin  {} → { sliceId, prize }
 *
 * The spin can answer 403 CAPTCHA_REQUIRED (scope "wheel"); the Quick Security
 * Check is solved locally and the spin is retried once.
 */
export async function getWheel(wallet, { verbose = true } = {}) {
  const { body } = await request({ method: "GET", path: "/api/rewards/wheel", wallet, verbose });
  return body ?? {};
}

export async function spinWheel(wallet, { verbose = true, autoCaptcha = true } = {}) {
  const call = () =>
    request({
      method: "POST",
      path: "/api/rewards/wheel/spin",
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
    const scope = error.body?.scope ?? "wheel";
    await solveCaptcha(wallet, { scope, verbose });
    return call();
  }
}

/** Prize text from a spin result, e.g. "150 GEMS", "+40 energy", "$1.25 cash". */
export function describePrize(prize, sliceId) {
  if (prize?.label) return prize.label;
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
  const { body } = await spinWheel(wallet, { verbose, autoCaptcha });
  const result = body ?? {};
  return {
    spun: true,
    sliceId: result.sliceId ?? null,
    prize: result.prize ?? null,
    label: describePrize(result.prize, result.sliceId),
    wheel,
  };
}
