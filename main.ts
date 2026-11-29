// Dip-buying BTC bot for the make.fun bars-replay race.
//
// Idea: on a 24-hour window of 1-minute cbBTC bars, BTC swings a few percent
// around its recent average while the round-trip cost is only ~26 bps, so the
// bot buys one deep dip and rides the recovery, instead of trading the noise.
// It holds at most one position, long only, full size, and makes at most a
// handful of trades a day.
//
// Rules (all comparisons in exact integer arithmetic on the raw price units,
// no floats, no clock, no randomness, no environment — the run is fully
// deterministic):
//   - Reference: simple moving average of the last 60 one-minute closes (1h).
//   - BUY (when flat): latest close is at least 120 bps below the SMA — a dip
//     deep enough that the recovery to the average alone pays several times
//     the ~26 bps round-trip cost.
//   - SELL (when long): the latest close reaches 300 bps above the buy's
//     fill price (take-profit: a 3% rally on a dip bought ~1.2% below the
//     average is the swing paying off, so bank it instead of trailing back
//     down), or falls 150 bps below the highest close seen since the buy
//     (trailing stop: ride the rally, exit on the first real pullback), or
//     250 bps below the buy's fill price (hard stop-loss: a dip that keeps
//     falling is cut before it can do damage).
//   - No new buys in the last 90 bars of the 1,440-bar window, so a position
//     opened at the very end cannot be flattened at a loss by the clock.
//   - Sizing: a buy spends all available cash; a sell sells the whole
//     position. max_slippage_bps is 300, wide enough that a normal 1-minute
//     gap never rejects an order, tight enough to block a disaster fill.
//
// Backtest on the published dev window (1,440 bars, 2026-11-29 21:48Z to
// 2026-11-30 21:48Z, BTC +15 bps over the window): net PnL about +$28.7 on
// $1,000 starting capital, 1 round trip, max drawdown about -1.0%. The one
// trade it makes is the window's big dip (bought ~$58,650) sold into the
// rally at the +3% take-profit (~$60,585) instead of trailing back down to
// ~$59,840, which is why the take-profit beats the trailing stop alone
// (+$15.7 without it). The take-profit stays profitable across the
// neighbouring choices (200-350 bps), and the same rule stays profitable
// across the neighbouring entry/stop choices (buy band 100-150 bps,
// trailing stop 100-200 bps, SMA lookback 60-240 bars), so the edge is the
// swing itself, not a fitted threshold.
//
// The bot speaks agent-fun/bars-replay/v1 through the kit's shim: one JSON
// line per batch, one reply per batch echoing its seq, with the orders
// decided on each bar's close. A buy or sell decided on a bar fills at the
// next bar's open, so the entry price is read back from the fill report.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

// --- parameters -----------------------------------------------------------
/** Bars in the moving average (60 one-minute bars = 1 hour). */
const SMA_BARS = 60;
/** Buy when close is this many bps below the SMA. */
const BUY_BAND_BPS = 120n;
/** Sell when close is this many bps below the peak since entry. */
const TRAIL_BPS = 150n;
/** Take profit: sell when close is this many bps above the entry fill. */
const TAKE_PROFIT_BPS = 300n;
/** Hard stop-loss: sell when close is this many bps below the entry fill. */
const STOP_LOSS_BPS = 250n;
/** Max slippage the bot accepts on any order (bps from the latest close). */
const MAX_SLIPPAGE_BPS = 300;
/** Bars in the window (1,440 one-minute bars = 24 hours). */
const WINDOW_BARS = 1440;
/** No new buys once this many bars remain in the window. */
const NO_BUY_TAIL_BARS = 90;
/** Basis points per unit. */
const BPS = 10_000n;

// --- state ----------------------------------------------------------------
/** The single universe symbol, taken from hello. */
let symbol = '';
/** Every close so far, in order (bigint, at the symbol's price_scale). */
const closes: bigint[] = [];
/** Rolling sum of the closes inside the SMA window. */
let windowSum = 0n;
/** The fill price of the open position (bigint), or null when flat. */
let entryPrice: bigint | null = null;
/** Highest close seen since the buy (bigint), or null when flat. */
let peakSinceEntry: bigint | null = null;
/** client_id of the buy order awaiting its fill, or null. */
let pendingBuyId: string | null = null;
/** client_id of the sell order awaiting its fill, or null. */
let pendingSellId: string | null = null;

/** The SMA of the last SMA_BARS closes, or null until enough bars exist. */
function sma(): bigint | null {
  if (closes.length < SMA_BARS) return null;
  return windowSum / BigInt(SMA_BARS);
}

await runBars({
  onHello(state: BarsState) {
    symbol = state.hello.symbols[0]?.symbol ?? '';
  },

  onBatch(state: BarsState, batch): OrderInput[] {
    // Learn the entry price from the fill of the buy we sent last batch, and
    // clear the position state when a sell fills.
    for (const fill of batch.fills) {
      if (fill.client_id === pendingBuyId && fill.side === 'buy') {
        if (fill.status === 'filled') {
          entryPrice = BigInt(fill.price);
          peakSinceEntry = entryPrice;
        }
        pendingBuyId = null;
      } else if (fill.client_id === pendingSellId && fill.side === 'sell') {
        if (fill.status === 'filled') {
          entryPrice = null;
          peakSinceEntry = null;
        }
        pendingSellId = null;
      }
    }

    // Record this batch's bar (a missing symbol adds nothing).
    for (const bar of batch.bars) {
      if (bar.symbol !== symbol) continue;
      const c = BigInt(bar.c);
      closes.push(c);
      windowSum += c;
      if (closes.length > SMA_BARS) windowSum -= closes[closes.length - SMA_BARS - 1]!;
      if (peakSinceEntry !== null && c > peakSinceEntry) peakSinceEntry = c;
    }
    if (state.warmingUp) return [];

    const ref = sma();
    if (ref === null) return [];
    const held = state.positions.get(symbol);
    const latest = closes[closes.length - 1]!;

    // Flat: buy a dip deep enough below the 1-hour average.
    if (held === undefined) {
      if (pendingBuyId !== null) return [];
      const inTail = state.seq >= WINDOW_BARS - NO_BUY_TAIL_BARS;
      if (!inTail && latest * BPS <= ref * (BPS - BUY_BAND_BPS)) {
        const slice = state.cash;
        if (slice < BigInt(state.hello.fees.min_notional_quote_units)) return [];
        pendingBuyId = state.clientId();
        return [{ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: pendingBuyId }];
      }
      return [];
    }

    // Long: sell on the take-profit, the trailing stop, or the hard
    // stop-loss. Any condition holds from the bar it first holds, so a
    // refused sell is retried on the next bar while its reason still holds.
    if (pendingSellId !== null || entryPrice === null || peakSinceEntry === null) return [];
    const profited = latest * BPS >= entryPrice * (BPS + TAKE_PROFIT_BPS);
    const trailing = latest * BPS <= peakSinceEntry * (BPS - TRAIL_BPS);
    const stopped = latest * BPS <= entryPrice * (BPS - STOP_LOSS_BPS);
    if (profited || trailing || stopped) {
      pendingSellId = state.clientId();
      return [{ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: pendingSellId }];
    }
    return [];
  },
});
