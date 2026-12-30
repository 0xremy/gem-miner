# energy-capacity

Buys **Energy Capacity** levels for each wallet in the local **`energy.xlsx`**
file at the repo root. It uses the newer endpoint:

```
GET  /api/user/balance
POST /api/upgrades/energy_capacity
→ { success: true, type: "energyCapacity", level, cost, nextCost,
    user: { gems, energyCapacity, upgradeEnergyLvl, … } }
```

Each purchase raises the level by 1 and costs `cost` gems. The next level costs
`nextCost`. The tool buys one level at a time until the API refuses (not enough
gems or max level). It never uses a fixed price.

## Run locally

Dependencies (`exceljs`, `undici`) are already in the repo root `node_modules`,
so no install is needed from this folder.

```powershell
cd energy-capacity
node src/index.js --dry-run          # read balances only; buy nothing
node src/index.js --limit 2          # try two wallets
node src/index.js --only 0x…         # one wallet
node src/index.js                    # every wallet in energy.xlsx
node src/index.js --file ..\other.xlsx
```

Options: `--dry-run`, `--file <path>`, `--only <address>[,<address>]`,
`--limit <n>`, `--no-proxy`, `--concurrency <n>`, `--help`.

The default file is `../energy.xlsx` (repo root). It does **not** read
`wallets.xlsx` unless you pass it with `--file` or `WALLETS_FILE`.

## Sheet format

First worksheet only. Headers are found by name on row 1:

| Header | Purpose |
|---|---|
| `Wallet Address` / `Address` | `0x…` wallet address |
| `Token` / `Bearer` | wallet bearer token |
| `Proxy` | optional; `host:port::user:pass` or `host:port:user:pass` |
| `Name` / `Label` | optional label |

Rows without a valid `0x…` address are skipped. Each request uses the row's
proxy unless `--no-proxy` is passed.

## Optional `.env`

Copy `.env.example` to `.env` and edit if needed:

```ini
GEM_BASE_URL=https://gemapi.bullshot.io
WALLETS_FILE=../energy.xlsx
CONCURRENCY=3
AUTH_RETRIES=3
```
