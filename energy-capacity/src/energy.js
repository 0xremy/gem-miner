/**
 * Energy Capacity upgrade via the newer endpoint:
 *
 *   POST /api/upgrades/energy_capacity
 *   → { success, type: "energyCapacity", level, cost, nextCost,
 *       user: { gems, energyCapacity, upgradeEnergyLvl, … } }
 *
 * Buys one level at a time until the API refuses (not enough gems or at max).
 * Prices come from the live responses, never from a configured cost.
 */

const MAX_BUYS = 5000;

const MAXED = /max|cap|limit|level/i;
const UNAFFORDABLE = /gems|afford|insufficient|not enough|balance|cost|price|coin/i;

function priceOf(body) {
  const candidates = [
    body?.nextCost,
    body?.upgrade?.nextCost,
    body?.upgrade?.cost,
    body?.cost,
    body?.price,
    body?.upgrade?.price,
  ];
  for (const candidate of candidates) {
    const price = Number(candidate);
    if (Number.isFinite(price) && price > 0) return price;
  }
  return null;
}

export async function upgradeEnergy({ name, address, client, dryRun = false }) {
  const start = await client.balance();
  const startGems = Number(start?.gems);
  const startCapacity = Number(start?.energyCapacity);
  if (!Number.isFinite(startGems)) throw new Error("balance response contained no gems");
  if (!Number.isFinite(startCapacity)) {
    throw new Error("balance response contained no energyCapacity");
  }

  const startLevel = Number.isFinite(Number(start?.upgradeEnergyLvl))
    ? Number(start.upgradeEnergyLvl)
    : null;

  const record = {
    name,
    address,
    startGems,
    endGems: startGems,
    startCapacity,
    endCapacity: startCapacity,
    startLevel,
    endLevel: startLevel,
    bought: 0,
    dryRun,
    atMax: false,
    stopReason: null,
    lastCost: null,
    nextPrice: null,
    buyError: null,
    verified: false,
  };

  if (dryRun) return record;

  while (record.bought < MAX_BUYS) {
    let result;
    try {
      result = await client.buyEnergy();
    } catch (error) {
      const body = error.body ?? {};
      const detail = String(body.error || body.message || error.message);
      const wanted = priceOf(body);
      if (wanted) record.nextPrice = wanted;

      if (error.status === 400) {
        if (MAXED.test(detail)) {
          record.atMax = true;
          record.stopReason = detail;
          break;
        }
        if (UNAFFORDABLE.test(detail)) {
          record.stopReason = detail;
          break;
        }
        record.buyError = detail;
        break;
      }

      record.buyError = detail;
      break;
    }

    if (result?.success === false) {
      const detail = String(result.message || "the upgrade endpoint refused the purchase");
      if (MAXED.test(detail)) {
        record.atMax = true;
      }
      record.stopReason = result.message || record.stopReason;
      record.buyError = detail;
      break;
    }

    record.bought += 1;
    record.lastCost = Number.isFinite(Number(result?.cost)) ? Number(result.cost) : record.lastCost;
    record.nextPrice = Number.isFinite(Number(result?.nextCost))
      ? Number(result.nextCost)
      : record.nextPrice;
    if (Number.isFinite(Number(result?.level))) record.endLevel = Number(result.level);

    const user = result?.user;
    if (user && Number.isFinite(Number(user.gems))) record.endGems = Number(user.gems);
    if (user && Number.isFinite(Number(user.energyCapacity))) {
      record.endCapacity = Number(user.energyCapacity);
    }
    if (user && Number.isFinite(Number(user.upgradeEnergyLvl))) {
      record.endLevel = Number(user.upgradeEnergyLvl);
    }
  }

  // Confirm with a fresh read.
  try {
    const final = await client.balance();
    if (Number.isFinite(Number(final?.gems))) record.endGems = Number(final.gems);
    if (Number.isFinite(Number(final?.energyCapacity))) {
      record.endCapacity = Number(final.energyCapacity);
    }
    if (Number.isFinite(Number(final?.upgradeEnergyLvl))) {
      record.endLevel = Number(final.upgradeEnergyLvl);
    }
    record.verified = true;
  } catch (error) {
    record.verifyError = error.message;
  }

  return record;
}
