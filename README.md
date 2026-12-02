# token-radar-entry

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/focuspoints/token-radar-entry/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/focuspoints/token-radar-entry/reward.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token launch radar for pre-token DeFi protocols built for make.fun's `token-radar-01` competition (Node 22, standard library only, offline static dashboard). It reads a sealed DefiLlama protocol snapshot, separates live-token protocols and non-farmable wrapped/staked/bridge/CEX derivatives, ranks 209 pre-token protocols (all 40/40 watchlist protocols plus 147 early below-floor and 22 ecosystem protocols) by an empirical implied launch value, and attaches a 5-step chain- and category-specific farm plan with estimated USD costs and time commitments to every protocol.

## Valuation Model (`empirical-radar-v1`)

Every implied value is computed deterministically from the snapshot's own figures with zero hardcoded protocol names:

```text
implied_value_usd = round(
  tvl_usd
  * category_multiple_shrunk
  * momentum_multiplier(change_7d)
  * maturity_multiplier(age_days)
  * chain_multiplier(chains.length)
)
```

- **Empirical Category Multiple:** Calibrated directly from the snapshot's own live-token protocols (`mcap_usd > 0`, 128 peers). Each peer's `mcap_usd / tvl_usd` ratio is winsorized to `[0.05x, 1.15x]`, and each category's median is shrunk via empirical Bayes (`k = 5` prior peers) toward the snapshot's global live median (`0.214x`), bounded to `[0.10x, 0.85x]`.
- **7-Day Momentum:** `1 + 0.35 * tanh(clamp(change_7d, -60, 150) / 35)` (`0.65x` to `1.35x`).
- **Tokenless Maturity:** `0.72 + 0.48 * min(age_days, 730) / 730` (`0.72x` to `1.20x`; missing `listed_at` dates use the pre-token cohort median age).
- **Multi-Chain Reach:** `1 + 0.06 * min(log2(chains.length), 3)` (`1.00x` to `1.18x`).
- **Farm Plans:** 5 concrete steps per protocol tailored to category and chain economics (gas token, bridge/tx USD cost ranges, working-capital tier, and setup/hold cadence).

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../kit/input/snapshot.json
```

Open `out/dashboard/index.html` in any browser (zero network requests required).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
