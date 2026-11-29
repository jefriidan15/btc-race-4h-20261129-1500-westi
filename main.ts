// TideRunner — BTC scalp bot for btc-race-4h-20261129-1500.
//
// A small deterministic state machine on 1-minute CBBTC closes (float64 only).
// Decisions are made on each batch's bar CLOSE; the harness fills at the next
// bar's open. Long only, one position, sells before buys in every reply.
//
// Modes:
//   flat — no position. r5 > +25 bps  -> buy min(cash, 50% equity), mode bm.
//          r1 < -10 bps              -> buy $100, mode dip (mean-reversion scalp).
//   bm   — momentum ride. Trailing stop 25 bps under the peak since entry.
//          r5 > +15 bps and position < 85% equity -> add $100.
//          r1 > +10 bps and position > $200       -> trim $100 (rip trim).
//   dip  — quick scalp. Exit when close is +/-8 bps from entry, or after
//          10 bars since entry, whichever comes first.
//
// Sizing is in bigint quote units (USDC, 6 decimals); sell quantities are raw
// qty units (8 decimals): qty = ceil(value * 10^7 / price) so a partial sell
// is always worth at least its target at the latest close (never below the
// $100 minimum notional). No clock, environment, network, randomness or file
// reads: the same bars always give the same orders.

import { runBars, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 100;

/** $100 in quote units (USDC, 6 decimals): the minimum notional. */
const HUNDRED_USDC = 100_000_000n;
const TWO_HUNDRED_USDC = 200_000_000n;

// Strategy parameters (bps unless noted).
const BM_TRIGGER_BPS = 25; // flat -> bm when the 5-bar return beats this
const BM_ADDON_BPS = 15; // bm add-on when the 5-bar return beats this
const TRAIL_BPS = 25; // bm trailing stop under the peak since entry
const DIP_TRIGGER_BPS = -10; // flat -> dip when the 1-bar return is below this
const DIP_EXIT_BPS = 8; // dip exit when close moves this far either way
const DIP_MAX_BARS = 10; // dip exit after this many bars since entry
const RIP_BPS = 10; // bm rip trim when the 1-bar return beats this

type Mode = 'flat' | 'bm' | 'dip';

let closes: number[] = [];
let barIndex = -1;
let mode: Mode = 'flat';
let entry = 0;
let peak = 0;
let entryBar = -1;

/** Raw qty units (scale 8) that sell `valueQuote` worth at `priceRaw` (scale 5),
 *  rounded up so the sold worth is never below the target at the latest close. */
function sellQtyForValue(valueQuote: bigint, priceRaw: bigint, heldQty: bigint): bigint {
  let q = (valueQuote * 10_000_000n + priceRaw - 1n) / priceRaw;
  if (q > heldQty) q = heldQty;
  return q;
}

await runBars({
  onBatch(state: BarsState, batch) {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = Number(bar.c);
    closes.push(close);
    barIndex += 1;
    const n = closes.length;
    const prev = n >= 2 ? closes[n - 2] : null;
    const fiveAgo = n >= 6 ? closes[n - 6] : null;
    const r1 = prev !== null ? ((close - prev) / prev) * 10000 : null;
    const r5 = fiveAgo !== null ? ((close - fiveAgo) / fiveAgo) * 10000 : null;

    if (state.warmingUp) return [];

    const held = state.positions.get(SYMBOL);
    const heldQty = held?.qty ?? 0n;
    const priceRaw = BigInt(bar.c);
    const posValue = held !== undefined ? state.value(SYMBOL, held.qty) : 0n;

    // Recovery guards: a fill the market refused can leave mode and position
    // out of sync. Re-sync instead of acting on a stale mode.
    if (mode !== 'flat' && heldQty === 0n) mode = 'flat';
    if (mode === 'flat' && heldQty > 0n) {
      mode = 'bm';
      entry = close;
      peak = close;
    }

    const sells: SellInput[] = [];
    const buys: BuyInput[] = [];

    if (mode === 'flat') {
      if (r5 !== null && r5 > BM_TRIGGER_BPS) {
        let notional = state.equity / 2n;
        const weightRoom = state.weightRoom(SYMBOL);
        if (notional > weightRoom) notional = weightRoom;
        if (notional > state.cash) notional = state.cash;
        if (notional >= HUNDRED_USDC) {
          buys.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
          mode = 'bm';
          entry = close;
          peak = close;
        }
      } else if (r1 !== null && r1 < DIP_TRIGGER_BPS) {
        if (state.cash >= HUNDRED_USDC) {
          buys.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: HUNDRED_USDC, max_slippage_bps: MAX_SLIPPAGE_BPS });
          mode = 'dip';
          entry = close;
          entryBar = barIndex;
        }
      }
    } else if (mode === 'bm') {
      if (close > peak) peak = close;
      if (close <= peak * (1 - TRAIL_BPS / 10000)) {
        sells.push({ side: 'sell', symbol: SYMBOL, qty: heldQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        mode = 'flat';
      } else if (r5 !== null && r5 > BM_ADDON_BPS && posValue < (state.equity * 85n) / 100n && state.cash >= HUNDRED_USDC) {
        const room = (state.equity * 85n) / 100n - posValue;
        let notional = HUNDRED_USDC;
        if (notional > room) notional = room;
        const weightRoom = state.weightRoom(SYMBOL);
        if (notional > weightRoom) notional = weightRoom;
        if (notional > state.cash) notional = state.cash;
        if (notional >= HUNDRED_USDC) {
          buys.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      } else if (r1 !== null && r1 > RIP_BPS && posValue > TWO_HUNDRED_USDC) {
        let v = posValue - HUNDRED_USDC;
        if (v > HUNDRED_USDC) v = HUNDRED_USDC;
        const q = sellQtyForValue(v, priceRaw, heldQty);
        if (q > 0n) sells.push({ side: 'sell', symbol: SYMBOL, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    } else {
      // dip mode: exit on +/-8 bps from entry, or after 10 bars.
      if (
        close >= entry * (1 + DIP_EXIT_BPS / 10000) ||
        close <= entry * (1 - DIP_EXIT_BPS / 10000) ||
        barIndex - entryBar >= DIP_MAX_BARS
      ) {
        sells.push({ side: 'sell', symbol: SYMBOL, qty: heldQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        mode = 'flat';
      }
    }

    return [...sells, ...buys];
  },
});
