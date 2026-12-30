import { readFileSync } from "node:fs";
import { request } from "../http.js";

/**
 * Quick Security Check captcha (scope "quest", "mining", ...).
 *
 * Flow the frontend uses:
 *   1. GET  /api/captcha/challenge?scope=quest → { captchaId, imageDataUri, expiresIn }
 *   2. POST /api/captcha/verify { captchaId, answer, scope }   (answer = 5 chars)
 *   3. retry the request that returned 403 CAPTCHA_REQUIRED
 *
 * The challenge image is an SVG with five stroke-font glyphs. Every glyph is a
 * vector path in a fixed 10×14 box, so we can read the exact characters without
 * any OCR service: each path is sampled to points and matched against the 32
 * glyph templates in captcha-templates.json (A–Z without I/O, digits 2–9).
 */

const TEMPLATES = JSON.parse(
  readFileSync(new URL("./captcha-templates.json", import.meta.url), "utf8"),
);

const GLYPH_RE = /<g transform="translate\([^"]*\)"><path d="([^"]+)"/g;

/** Parse an M/L path into evenly spaced points along its strokes. */
function samplePath(d, step = 0.12) {
  const pts = [];
  const tokens = d.match(/[ML]\s*-?[\d.]+\s*-?[\d.]+/g) ?? [];
  let cur = null;
  for (const token of tokens) {
    const [, cmd, xs, ys] = token.match(/^([ML])\s*(-?[\d.]+)\s*(-?[\d.]+)$/);
    const p = [Number(xs), Number(ys)];
    if (cmd === "M" || !cur) {
      pts.push(p);
      cur = p;
      continue;
    }
    const [x0, y0] = cur;
    const dx = p[0] - x0;
    const dy = p[1] - y0;
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / step));
    for (let i = 1; i <= n; i++) pts.push([x0 + (dx * i) / n, y0 + (dy * i) / n]);
    cur = p;
  }
  return pts;
}

function nearestMean(a, b) {
  let sum = 0;
  for (const [x, y] of a) {
    let m = Infinity;
    for (const [u, v] of b) {
      const dd = (x - u) ** 2 + (y - v) ** 2;
      if (dd < m) m = dd;
    }
    sum += Math.sqrt(m);
  }
  return sum / a.length;
}

function hausdorff(a, b) {
  let mx = 0;
  for (const [x, y] of a) {
    let m = Infinity;
    for (const [u, v] of b) {
      const dd = (x - u) ** 2 + (y - v) ** 2;
      if (dd < m) m = dd;
    }
    if (Math.sqrt(m) > mx) mx = Math.sqrt(m);
  }
  return mx;
}

/** Symmetric shape distance: mean offset plus the worst outlier, so extra strokes count. */
function glyphDistance(a, b) {
  const chamfer = (nearestMean(a, b) + nearestMean(b, a)) / 2;
  return chamfer + 0.35 * Math.max(hausdorff(a, b), hausdorff(b, a));
}

const PREPARED = TEMPLATES.map((t) => ({ char: t.char, pts: samplePath(t.d) }));

/** Classify one glyph path to its character. */
export function classifyGlyph(d) {
  const pts = samplePath(d);
  let best = { char: "?", distance: Infinity };
  let second = Infinity;
  for (const t of PREPARED) {
    const distance = glyphDistance(pts, t.pts);
    if (distance < best.distance) {
      second = best.distance;
      best = { char: t.char, distance };
    } else if (distance < second) {
      second = distance;
    }
  }
  return { ...best, margin: second - best.distance };
}

/** Decode a data URI (base64 SVG or plain text) to its string content. */
function decodeDataUri(dataUri) {
  if (typeof dataUri !== "string") throw new Error("captcha challenge has no image");
  const comma = dataUri.indexOf(",");
  if (comma < 0) return dataUri;
  const meta = dataUri.slice(0, comma);
  const data = dataUri.slice(comma + 1);
  return meta.includes(";base64") ? Buffer.from(data, "base64").toString("utf8") : decodeURIComponent(data);
}

/** Solve a captcha image: returns its five characters (e.g. "AJQST"). */
export function solveCaptchaImage(imageDataUri) {
  const svg = decodeDataUri(imageDataUri);
  const glyphs = [...svg.matchAll(GLYPH_RE)].map((m) => m[1]);
  if (glyphs.length === 0) throw new Error("captcha image has no SVG glyphs");
  const results = glyphs.map(classifyGlyph);
  const weak = results.find((r) => r.distance > 1.4);
  if (weak) {
    throw new Error(
      `captcha glyph "${weak.char}" is uncertain (distance ${weak.distance.toFixed(2)})`,
    );
  }
  return results.map((r) => r.char).join("");
}

/** GET /api/captcha/challenge?scope=quest • scope=mining|quest|withdraw|wheel|chest */
export async function getCaptchaChallenge(wallet, scope = "quest", { verbose = true } = {}) {
  const { body } = await request({
    method: "GET",
    path: "/api/captcha/challenge",
    query: { scope },
    wallet,
    verbose,
  });
  return body ?? {};
}

/** POST /api/captcha/verify { captchaId, answer, scope } */
export async function verifyCaptcha(wallet, { captchaId, answer, scope = "quest" }, { verbose = true } = {}) {
  const { body } = await request({
    method: "POST",
    path: "/api/captcha/verify",
    payload: { captchaId, answer, scope },
    wallet,
    verbose,
  });
  return body ?? {};
}

/**
 * Fetch a challenge, solve it locally and submit it. Retries with a fresh
 * challenge if the glyphs are unclear or the code expired.
 */
export async function solveCaptcha(wallet, { scope = "quest", verbose = true, maxAttempts = 3 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const challenge = await getCaptchaChallenge(wallet, scope, { verbose: false });
      if (!challenge.captchaId) throw new Error("captcha challenge has no id");
      const answer = solveCaptchaImage(challenge.imageDataUri);
      await verifyCaptcha(wallet, { captchaId: challenge.captchaId, answer, scope }, { verbose });
      return { answer, captchaId: challenge.captchaId };
    } catch (error) {
      lastError = error;
      if (verbose) {
        console.log(`  captcha attempt ${attempt} failed: ${error.message}`);
      }
    }
  }
  throw lastError ?? new Error("captcha solve failed");
}
