import ExcelJS from "exceljs";
import { HDNodeWallet, Mnemonic, Wallet } from "ethers";
import { request } from "../http.js";
import { solveCaptcha } from "./captcha.js";

/**
 * Links an X (Twitter) handle to a wallet that was created from a seed phrase.
 *
 * The game has no password: the wallet key signs the link message itself.
 *
 *   POST /api/auth/nonce        { walletAddress }            → { nonce, message }
 *   sign login message with the wallet                       → signature
 *   POST /api/auth/login        { walletAddress, signature, message } → { token }
 *   GET  /api/user/me           Bearer token                 → { twitterHandle, ... }
 *   POST /api/user/link-twitter { twitterHandle, signature, timestamp }
 *
 * The link message is the exact one the site signs:
 *
 *   Update X (Twitter) on Bull GEM:
 *   Handle: @<handle>
 *   Wallet: <address>
 *   Timestamp: <unix seconds>
 *
 * A row is skipped when /api/user/me already has a twitterHandle. If the
 * existing handle differs from the sheet, the row is skipped and reported.
 */

const ADDRESS_RE = /^0x[0-9a-f]{40}$/i;
const HANDLE_RE = /^[a-zA-Z0-9_]{1,20}$/;
const PRIVATE_KEY_RE = /^(0x)?[0-9a-f]{64}$/i;
const RETRY_STATUS = new Set([429, 502, 503, 504]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const backoff = (attempt) => Math.min(15000, 1500 * 2 ** (attempt - 1));

const COLUMNS = {
  name: "name",
  walletname: "name",
  label: "name",
  walletaddress: "address",
  address: "address",
  seedphrase: "seed",
  seed: "seed",
  mnemonic: "seed",
  privatekey: "privateKey",
  privkey: "privateKey",
  x: "handle",
  xusername: "handle",
  twitter: "handle",
  twitterhandle: "handle",
  twitterusername: "handle",
};

const normalize = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Reads x.xlsx: Name | Wallet Address | Seed Phrase | X. */
export async function readXWorkbook(path = "x.xlsx") {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(path);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error(`${path} has no worksheet`);

  const at = {};
  sheet.getRow(1).eachCell((cell, column) => {
    const field = COLUMNS[normalize(cell.text)];
    if (field && !at[field]) at[field] = column;
  });
  if (!at.address) throw new Error(`${path} is missing the "Wallet Address" column`);
  if (!at.seed && !at.privateKey) throw new Error(`${path} is missing the "Seed Phrase" column`);

  const rows = [];
  for (let r = 2; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const pick = (field) => (at[field] ? row.getCell(at[field]).text.trim() : "");
    const address = pick("address");
    const seed = pick("seed").replace(/\s+/g, " ").trim();
    const privateKey = pick("privateKey").replace(/\s+/g, "").trim();
    const handle = pick("handle").replace(/^@/, "").trim();
    if (!address && !seed && !privateKey && !handle) continue;
    rows.push({ row: r, name: pick("name") || `row-${r}`, address, seed, privateKey, handle });
  }
  return rows;
}

/** Derives the wallet that owns `address` from its seed phrase (or private key). */
export function signerFor({ address, seed, privateKey }, { limit = 20 } = {}) {
  const want = String(address).trim().toLowerCase();
  if (!ADDRESS_RE.test(want)) throw new Error(`wallet address "${address}" is not a 0x… address`);

  const secret = String(privateKey || "").trim() || String(seed || "").trim();
  if (!secret) throw new Error("row has neither a seed phrase nor a private key");

  if (PRIVATE_KEY_RE.test(secret)) {
    const wallet = new Wallet(secret);
    if (wallet.address.toLowerCase() !== want) {
      throw new Error(`private key does not belong to ${want}`);
    }
    return wallet;
  }

  if (privateKey) throw new Error("the Private Key cell is not a 0x… 64-hex-character key");

  let mnemonic;
  try {
    mnemonic = Mnemonic.fromPhrase(secret);
  } catch {
    throw new Error("seed phrase is not a valid BIP-39 mnemonic");
  }

  for (let index = 0; index < limit; index += 1) {
    const wallet = HDNodeWallet.fromMnemonic(mnemonic, `m/44'/60'/0'/0/${index}`);
    if (wallet.address.toLowerCase() === want) return wallet;
  }
  throw new Error(`seed phrase does not derive ${want} in the first ${limit} addresses`);
}

export function linkXMessage(handle, address, timestamp) {
  // The server rebuilds this message with the handle and wallet in lowercase,
  // so the signature must use the lowercase forms too.
  return `Update X (Twitter) on Bull GEM:\nHandle: @${String(handle).toLowerCase()}\nWallet: ${String(address).toLowerCase()}\nTimestamp: ${timestamp}`;
}

async function withRetry(fn, { attempts = 4 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      const retryable = error?.status === undefined || RETRY_STATUS.has(error.status);
      if (!retryable || attempt >= attempts) throw error;
      await sleep(backoff(attempt));
    }
  }
}

/** Signs the login nonce and returns a fresh JWT. No token is stored on disk. */
export async function loginWallet(address, signer, { verbose = false } = {}) {
  const lower = address.toLowerCase();
  const anon = { label: lower.slice(0, 8), walletAddress: lower, token: "", proxy: null };

  const nonce = await withRetry(() =>
    request({
      method: "POST",
      path: "/api/auth/nonce",
      payload: { walletAddress: lower },
      wallet: anon,
      verbose,
    }),
  );
  const message = nonce.body?.message || `Sign in to Bull GEM on Base: ${nonce.body?.nonce}`;
  const signature = await signer.signMessage(message);

  const login = await withRetry(() =>
    request({
      method: "POST",
      path: "/api/auth/login",
      payload: { walletAddress: lower, signature, message },
      wallet: anon,
      verbose,
    }),
  );
  if (!login.body?.token) throw new Error("login succeeded but returned no token");
  return login.body.token;
}

export async function getMe(wallet, { verbose = false } = {}) {
  const { body } = await withRetry(() =>
    request({ method: "GET", path: "/api/user/me", wallet, verbose }),
  );
  return body ?? {};
}

/**
 * Signs the link message and calls POST /api/user/link-twitter.
 * If the server asks for a captcha, it is solved (scope from the error) and the
 * request is retried once.
 */
export async function linkX(wallet, signer, handle, { verbose = false, autoCaptcha = true } = {}) {
  const timestamp = Math.floor(Date.now() / 1000);
  const message = linkXMessage(handle, wallet.walletAddress, timestamp);
  const signature = await signer.signMessage(message);
  const payload = { twitterHandle: handle, signature, timestamp };

  const call = () =>
    withRetry(() =>
      request({
        method: "POST",
        path: "/api/user/link-twitter",
        payload,
        wallet,
        verbose,
      }),
    );

  try {
    return (await call()).body ?? {};
  } catch (error) {
    const needsCaptcha =
      error?.body?.code === "CAPTCHA_REQUIRED" || error?.body?.captchaRequired === true;
    if (!autoCaptcha || !needsCaptcha) throw error;
    await solveCaptcha(wallet, { scope: error.body?.scope ?? "link", verbose });
    return (await call()).body ?? {};
  }
}

/**
 * Checks one workbook row and links its X handle when none is linked.
 *
 * Returns { status, ... } where status is one of:
 *   "already"      wallet already has the same handle
 *   "mismatch"     wallet is linked to another handle (untouched)
 *   "would-link"   dry run: wallet has no handle, link skipped
 *   "linked"       link request succeeded
 *   "skipped"      invalid row (address / handle)
 *   "error"        login, check or link failed
 */
export async function checkAndLinkX(row, { dryRun = false, verbose = false } = {}) {
  const handle = String(row.handle ?? "").trim().replace(/^@/, "");
  const address = String(row.address ?? "").trim();
  const label = row.name || `row-${row.row}`;

  if (!HANDLE_RE.test(handle)) return { status: "skipped", reason: "missing or invalid X handle" };
  if (!ADDRESS_RE.test(address)) return { status: "skipped", reason: "invalid wallet address" };

  let signer;
  try {
    signer = signerFor(row);
  } catch (error) {
    return { status: "error", reason: error.message };
  }

  const lower = address.toLowerCase();
  let token;
  try {
    token = await loginWallet(lower, signer, { verbose });
  } catch (error) {
    return { status: "error", reason: `login failed: ${reasonOf(error)}` };
  }

  const wallet = { label, walletAddress: lower, token, proxy: null };
  let me;
  try {
    me = await getMe(wallet, { verbose });
  } catch (error) {
    return { status: "error", reason: `user/me failed: ${reasonOf(error)}` };
  }

  const linked = String(me.twitterHandle ?? "").trim().replace(/^@/, "");
  if (linked) {
    if (linked.toLowerCase() === handle.toLowerCase()) {
      return { status: "already", linked };
    }
    return { status: "mismatch", linked, wanted: handle };
  }

  if (dryRun) return { status: "would-link", handle };

  try {
    const result = await linkX(wallet, signer, handle, { verbose });
    return { status: "linked", handle, result };
  } catch (error) {
    return { status: "error", reason: `link failed: ${reasonOf(error)}` };
  }
}

function reasonOf(error) {
  const body = error?.body;
  const detail = typeof body === "string" ? body : body?.error || body?.message;
  return detail ? `${error.message} — ${detail}` : error.message;
}
