import { fetch as undiciFetch } from "undici";
import { config } from "./config.js";
import { dispatcherFor } from "./proxy.js";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

const RETRY_STATUS = new Set([429, 502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const backoff = (attempt) =>
  Math.min(8000, 900 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 400);

export function createClient({ token, address, proxy }) {
  const via = proxy ? ` (via proxy ${proxy.label})` : "";

  async function request({ method = "POST", path, body }) {
    const url = new URL(config.baseUrl + path);
    const init = {
      method,
      headers: {
        accept: "*/*",
        "accept-language": "en-US,en;q=0.9",
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        "x-wallet-address": address,
        referer: "https://gem.bullshot.io/",
        origin: "https://gem.bullshot.io",
        "user-agent": process.env.GEM_USER_AGENT || DEFAULT_USER_AGENT,
      },
    };
    if (body !== undefined) init.body = JSON.stringify(body);
    if (proxy) init.dispatcher = dispatcherFor(proxy);

    for (let attempt = 1; ; attempt += 1) {
      let response;
      try {
        response = await undiciFetch(url, init);
      } catch (error) {
        const cause = error.cause?.code || error.cause?.message;
        if (attempt > config.retries) {
          const hint =
            proxy && /cancel|socket|ECONN/i.test(String(cause))
              ? " (proxy refused the tunnel — check that row's Proxy value)"
              : "";
          throw new Error(`${method} ${path} failed${cause ? `: ${cause}` : ""}${via}${hint}`);
        }
        await sleep(backoff(attempt));
        continue;
      }

      const text = await response.text();
      let body = text;
      try {
        body = text === "" ? null : JSON.parse(text);
      } catch {
        // Not JSON — usually a Cloudflare interstitial.
      }

      if (response.ok) return body;

      const message = typeof body === "object" && body?.message ? `: ${body.message}` : "";
      const error = new Error(`${method} ${path} → ${response.status}${message}${via}`);
      error.status = response.status;
      error.body = body;

      if (!RETRY_STATUS.has(response.status) || attempt > config.retries) throw error;

      const after = Number(response.headers.get("retry-after"));
      await sleep(
        Number.isFinite(after) && after > 0 ? Math.min(10_000, after * 1000) : backoff(attempt),
      );
    }
  }

  return {
    /** { gems, energy, miningPower, level, energyCapacity, upgradeEnergyLvl, … } */
    balance: () => request({ method: "GET", path: "/api/user/balance" }),
    /**
     * Buys one Energy Capacity level:
     *   → { success, type, level, cost, nextCost, user: { gems, energyCapacity, upgradeEnergyLvl, … } }
     */
    buyEnergy: () => request({ method: "POST", path: "/api/upgrades/energy_capacity" }),
  };
}
