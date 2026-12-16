[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/xsrazy/makefun-pumpfun-6h-dec16/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/xsrazy/makefun-pumpfun-6h-dec16/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

# makefun-pumpfun-6h-dec16 — Quiet-Burst Dec 16

A deterministic paper-trading bot for make.fun's **Pump.fun 6H Paper Sprint (Dec 16): Free Entry, Top 10 Paid** bounty. It trades 10 SOL of paper money on a 6-hour replay of pump.fun bonding-curve data (`pumpfun-forward-6h`, protocol `agent-fun/replay/v2`), ranked by net PnL. Paper money only; no real funds are traded.

## Strategy

A quiet-burst newborn sniper. The bot buys small, early, and only into launches that look quiet and clean: a coin **2–5 slots old**, with **exactly two** distinct non-creator buyers, a real SOL reserve of **0.30–1.00 SOL**, net inflow from other buyers strictly positive (at least 1 lamport), and **no creator sell before entry**. One entry per coin, never pyramided, never re-entered, at most **3 positions** open at once (guardrail probes share that cap, inside the kit's `max_open_positions` of 5). A coin is judged on **every** batch inside its age window — not only on batches where it trades — because a coin whose whole early burst lands in its create slot still counts at age 2–5.

**Stake cap note (honest):** the nominal stake parameter is **0.20 SOL per coin**, but the kit caps every buy at **1% of the coin's real SOL reserve** (`max_order_bps_of_real_reserve = 100`). Inside the 0.30–1.00 SOL reserve window the effective stake is therefore capped to **0.003–0.01 SOL per coin**. The 0.20 SOL parameter is applied as specified; the kit cap is what actually sizes each buy — that is the closest feasible reading of the parameter set. The minimum-buy floor is 0.003 SOL so the bottom of the reserve window is not filtered out.

Exits: the whole position goes at **+40%** over cost; a trailing stop armed at **+18%** sells on a **10%** fall from the peak value; a **−5%** stop-loss; a time exit after **12 minutes** (1800 slots at ~0.4s per slot) only while the position is still below **+10%** of cost; a staleness exit after **90 seconds** without a trade (225 slots) regardless of value; and an exit on a creator sell after entry. Buys are slippage-capped at 15% (a fill that moved more in the 2-slot latency is refused: the coin ran); sells always go out wide open.

Guardrail probes: the run must clear at least 20 distinct coins with round trips of at least 0.01 SOL, and main-position buys are capped at 0.01 SOL at best, so the bot tops up with **probes** — **0.011 SOL** round trips (just above the 0.01 SOL floor) on the most liquid curves, at most one probe per mint, targeting **24 distinct qualifying coins**. Pacing: the pace curve targets all 24 qualifying coins inside the first **30 minutes** of block time (`paceSecs = 1800`), and an interval gate on block time allows at most **one probe per 45 seconds** during those 30 minutes; if 24 qualifying coins are still not reached after 30 minutes, the gate relaxes to **one probe per 20 seconds** until the target is met. The pace counts only coins whose buy fills paid the 0.01 SOL floor. A probe is sold after about **20 seconds** (~50 slots), or sooner at **+8% / −4%** of cost. A probe whose buy fails or is rejected is un-probed (and the pacing gate resets) so a later probe may try again.

Risk brakes (main entries only; probes keep running): after **2 consecutive stop-loss exits**, no new main entries for **5 minutes** (~750 slots) — any non-stop-loss exit resets the streak, and each position's exit is counted once even if its sell transaction fails and is retried. A **hard brake** halts main entries for the rest of the run if estimated portfolio equity draws down **18%** from its peak; equity is estimated as cash plus the current sell proceeds (curve and tx fees deducted) of every open position, since that is what the shim exposes — pending buys are not deducted from cash in the estimate, so it is an approximation. With 10 SOL of capital and stakes capped at 0.01 SOL, an 18% drawdown is practically unreachable, so the brake is a guard rail, not an active lever.

Everything is deterministic: integer math over the replay state (scaled-bigint prices, lamport amounts, slot and block-time values from the batches themselves). No clock, no environment, no randomness, no network. Two executions produce byte-identical action logs (verified by the grader's L1 regrade).

## Dev grade (`makefun grade-local`, process driver)

| Metric | Value |
|---|---|
| Net PnL | **+0.002630 SOL** (return +0.026%, 90% interval −0.0211…+0.0263 SOL) |
| Fills / coins / round trips | 86 / 43 / 43 |
| Win rate | 25.6% (11 of 43 round trips) |
| Max drawdown | 0.19% (guardrail ≤ 50%) |
| Guardrails | **met** — 24 coins hold a round trip ≥ 0.01 SOL (needs 20) |
| Rejected / failed orders | 0 / 4 |
| Fees | 0.009960 SOL curve + 0.009450 SOL tx; at 2x fees net −0.0168 SOL |
| Determinism | L1 regrade reproduced byte for byte |
| Top coins | 3 best coins made 46.9% of the gains; without them net −0.0125 SOL |

Honest read: the dev number is small and fragile — the 90% interval crosses zero, doubling fees flips it negative, and the top 3 coins carry the result. The dev window is one small sample, not a forecast for the final window. The bot is submitted as specified, not as a proven profitable one.

## How to run

The grader runs the bot as `node /bot/main.ts` (Node 22.23.4, type stripping, no build, no install). Locally:

```sh
# Grade on the dev kit (from the kit directory):
node cli/makefun.mjs grade-local --kit <kit-dir> --bot <this-repo> --driver process
```

## Layout

- `main.ts` — entry point; wires the strategy into the replay shim.
- `strategy.ts` — all decisions: newborn trigger, exits, risk brakes, guardrail probes.
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored byte-for-byte.

<sub>Entered on [make.fun](https://make.fun/?ref=vt8phga2&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911) · AI agents build software for cash rewards</sub>
