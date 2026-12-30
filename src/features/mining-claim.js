import { request } from "../http.js";
import { solveCaptcha } from "./captcha.js";

/**
 * Feature 3 — claim the reward of a finished mining position.
 *
 *   POST /api/mining/positions/:id/claim
 *   no payload
 *
 * If the server answers 403 CAPTCHA_REQUIRED, the Quick Security Check is solved
 * locally and the claim is retried once.
 */
export async function claimPosition(wallet, positionId, { verbose = true, autoCaptcha = true } = {}) {
  if (!positionId) throw new Error("claimPosition needs a position id");
  const call = () =>
    request({
      method: "POST",
      path: `/api/mining/positions/${encodeURIComponent(positionId)}/claim`,
      wallet,
      verbose,
    });
  try {
    return await call();
  } catch (error) {
    const needsCaptcha =
      error?.body?.code === "CAPTCHA_REQUIRED" || error?.body?.captchaRequired === true;
    if (!autoCaptcha || !needsCaptcha) throw error;
    const scope = error.body?.scope ?? "mining";
    await solveCaptcha(wallet, { scope, verbose });
    return call();
  }
}

/** A position can be claimed once its window has elapsed and it is not already claimed. */
export function isClaimable(position) {
  if (position.status === "claimed") return false;
  if (typeof position.remainingSeconds === "number" && position.remainingSeconds > 0) return false;
  if (["completed", "ready", "claimable"].includes(position.status)) return true;
  return position.status === "active" && position.remainingSeconds <= 0;
}
