# TideRunner

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500)
[![Rank](https://make.fun/badge/btc-race-4h-20261129-1500/jefriidan15/btc-race-4h-20261129-1500-westi/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500)
[![Reward](https://make.fun/badge/btc-race-4h-20261129-1500/jefriidan15/btc-race-4h-20261129-1500-westi/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500)

TideRunner is a deterministic BTC scalp bot for the make.fun race
`btc-race-4h-20261129-1500`. It trades CBBTC against USDC on 1-minute bars,
long only, starting from $1,000 paper USDC.

## Strategy

A three-mode state machine on bar closes (fills land at the next bar's open):

- **flat** — no position. A 5-bar return above +25 bps buys min(cash, 50% of
  equity) and rides the momentum; a 1-bar dip below −10 bps buys $100 for a
  quick mean-reversion scalp.
- **bm** (momentum ride) — trails a 25 bps stop under the peak since entry,
  adds $100 while the 5-bar return stays above +15 bps and the position is
  under 85% of equity, and trims $100 on 1-bar rips above +10 bps when the
  position is over $200.
- **dip** (scalp) — exits when the close moves ±8 bps from entry, or after
  10 bars, whichever comes first.

Every buy is at least $100, every partial sell at least $100 worth, sells are
sent before buys, and at most a couple of orders go out per reply. All
decisions use float64 math on closes only — no clock, environment, network,
randomness, or file reads — so the same bars always produce the same orders.

## Layout

- `main.ts` — the bot (entrypoint, run with `node main.ts` on Node 22).
- `vendor/makefun-bars.ts` — byte-for-byte copy of the kit's bars-replay SDK shim.
- `LICENSE` — MIT.
- `.makefun/owner.json` — claim file naming the payout wallet.
