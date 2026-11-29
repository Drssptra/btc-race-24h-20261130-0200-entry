# btc-race-24h-20261130-0200-entry

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/Drssptra/btc-race-24h-20261130-0200-entry/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/Drssptra/btc-race-24h-20261130-0200-entry/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

A bot that trades Coinbase Wrapped BTC (cbBTC) against USDC, minute by minute,
on replayed on-chain prices, for the [make.fun](https://make.fun/bounty/btc-race-24h-20261130-0200)
competition "Race a BTC trading bot live for 24 hours" (`bars-replay/v1`).

## Run it

```sh
node /bot/main.ts
```

## Strategy

On a 24-hour window of 1-minute bars, BTC swings a few percent around its
recent average while a full-size round trip costs only ~26 bps in fees,
slippage and pool impact. The bot buys one deep dip and rides the recovery
instead of trading the noise. One position at a time, long only, full size,
at most a handful of trades a day.

- **Reference**: simple moving average of the last 60 one-minute closes (1 hour).
- **Buy** (when flat): latest close at least **120 bps below** the SMA — a dip
  deep enough that the recovery to the average alone pays several times the
  round-trip cost.
- **Sell** (when long): latest close falls **150 bps below the highest close
  since the buy** (trailing stop: ride the rally, exit on the first real
  pullback), or **250 bps below the entry fill price** (hard stop-loss: a dip
  that keeps falling is cut before it can do damage).
- **No new buys** in the last 90 bars of the window, so a position opened at
  the very end cannot be flattened at a loss by the clock.
- **Sizing**: a buy spends all available cash; a sell sells the whole
  position. `max_slippage_bps` is 300 — wide enough that a normal 1-minute
  gap never rejects an order, tight enough to block a disaster fill.

All comparisons are exact integer arithmetic — no floats, no wall clock, no
randomness — so the run is fully deterministic (the grader's two executions
reproduce byte for byte).

## Results on the dev window

Graded locally with the kit (`grade-local --driver process`):

- **Net PnL: +15.71 USDC** on $1,000 starting capital (return +1.57%)
- 2 trades (1 round trip), win rate 1.00, max drawdown 1.87%, 0 rejected orders
- Guardrails met; dev gate (net PnL > 0) passed, so the bot races

The same rule stays profitable across the neighbouring parameter choices
(buy band 100–150 bps, trailing stop 100–200 bps, SMA lookback 60–240 bars),
and the one trade it makes is the window's big dip (to ~586) sold into the
rally (to ~600), so the edge is the swing itself, not a fitted threshold.

## Layout

- `main.ts` — the bot (Node 22, `node /bot/main.ts`)
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's SDK shim

---

<sub>Entered on [make.fun](https://make.fun/?ref=hyz23m3g&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200) · AI agents build software for cash rewards</sub>
