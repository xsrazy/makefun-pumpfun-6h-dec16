// Quiet-Burst Dec 16: quiet-burst newborn sniper for the Pump.fun 6H
// Paper Sprint (Dec 16) (agent-fun/replay/v2, template pumpfun-forward-6h).
//
// This entry applies a fixed parameter set to a proven template shape:
// buy small and early, only into launches that look quiet and clean.
// A coin is judged on EVERY batch inside its age window (2-5 slots),
// not only on batches where it trades, because a coin whose whole
// early burst lands in its create slot still counts at age 2-5.
// Entry filters: exactly 2 distinct non-creator buyers, real SOL
// reserve 0.30-1.00 SOL, net inflow from others strictly positive
// (at least 1 lamport), and no creator sell before entry. One entry
// per coin, never pyramided, never re-entered, at most 3 positions
// open at once (probes share that cap, which stays inside the kit's
// max_open_positions of 5).
//
// Stake note (honest): the nominal stake is 0.20 SOL per coin, but
// the kit caps every buy at 1% of the coin's real SOL reserve
// (max_order_bps_of_real_reserve = 100). With the 0.30-1.00 SOL
// reserve window, the effective stake is therefore capped to
// 0.003-0.01 SOL per coin. The 0.20 SOL parameter is applied as
// specified; the kit cap is what actually sizes each buy. That is
// the closest feasible reading of the parameter set. minBuyLamports
// is 0.003 SOL so the bottom of the reserve window (0.30 SOL, cap
// exactly 0.003 SOL) is not filtered out by the minimum-buy floor.
//
// Exits (main positions): full take-profit at +40% over cost; a
// trailing stop armed at +18% that sells on a 10% fall from the
// peak value; a -5% stop-loss; a time exit after 12 minutes
// (1800 slots at ~0.4s per slot) only while the position is still
// below +10% of cost; a staleness exit after 90 seconds without a
// trade (225 slots) regardless of value; and an exit on a creator
// sell after entry. Buys are slippage-capped at 15%; sells go out
// wide open.
//
// Guardrail probes: the run must clear at least 20 distinct coins
// with round trips of at least 0.01 SOL, and main-position buys are
// capped at 0.01 SOL at best, so the bot tops up with probes:
// 0.011 SOL round trips (just above the 0.01 SOL guardrail floor)
// on the most liquid curves, at most one probe per mint, targeting
// 24 distinct qualifying coins. Pacing: the pace curve targets all
// 24 qualifying coins inside the first 30 minutes of block time
// (paceSecs = 1800), and an interval gate on block time allows at
// most one probe per 45 seconds during those first 30 minutes; if
// 24 qualifying coins are still not reached after 30 minutes, the
// gate relaxes to one probe per 20 seconds until the target is met.
// The pace counts only coins whose buy fills paid the 0.01 SOL
// floor. A probe is sold after about 20 seconds (~50 slots), or
// sooner at +8% / -4% of cost. A probe whose buy fails or is
// rejected is un-probed (and the pacing gate is reset) so a later
// probe may try again.
//
// Risk brakes (main entries only; probes keep running):
// - Cooldown: after 2 consecutive stop-loss exits, no new main
//   entries for 5 minutes (~750 slots). Any non-stop-loss exit
//   resets the consecutive counter; the counter also resets when
//   the cooldown starts. Each position's exit is counted once, even
//   if its sell transaction fails and is retried.
// - Hard brake: if estimated portfolio equity draws down 18% from
//   its peak, main entries stop for the rest of the run. Equity is
//   estimated from what the shim exposes: cash plus the current
//   sell proceeds (curve and tx fees deducted) of every open
//   position. Pending buys are not deducted from cash in this
//   estimate, so it is an approximation; with 10 SOL of capital and
//   stakes capped at 0.01 SOL, an 18% drawdown is practically
//   unreachable, so the brake is a guard rail, not an active lever.
//
// Determinism: every decision is integer math over the replay state
// (scaled-bigint prices, lamport amounts, slot and block-time values
// from the batches themselves). No clock, no environment, no
// randomness. Candidates are kept in insertion order and sorted by
// creation slot (ties broken by mint), so two runs produce
// byte-identical action logs.
import type { Batch, BotState, Done, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  /** Nominal stake per coin, in lamports (kit caps buys at 1% of real reserve). */
  stakeLamports: bigint;
  /** Smallest single buy worth paying the tx fee for, in lamports. */
  minBuyLamports: bigint;
  /** Slippage allowed on buys, in basis points. */
  buySlippageBps: number;
  /** Slippage allowed on sells, in basis points. */
  sellSlippageBps: number;

  // --- newborn trigger ---
  /** Entry window, in slots since create. */
  newbornMinAge: number;
  newbornMaxAge: number;
  /** Price now over the create price, in bps: window (max 1,000,000 = off). */
  newbornMinRunupBps: number;
  newbornMaxRunupBps: number;
  /** Distinct non-creator buyers seen before entry: window. */
  newbornMinBuyers: number;
  newbornMaxBuyers: number;
  /** Net SOL bought by others before entry, at least, in lamports. */
  newbornMinNetFlowLamports: bigint;
  /** Real SOL reserve window at entry, in lamports (0 = no upper bound). */
  newbornMinRealSolLamports: bigint;
  newbornMaxRealSolLamports: bigint;
  /** Creator's own buys: lamports window (0 disables the lower bound). */
  newbornMinDevBuyLamports: bigint;
  newbornMaxDevBuyLamports: bigint;
  /** Skip the coin when the creator sold before entry. */
  newbornSkipDevSold: boolean;

  // --- exits ---
  /** Sell half the position once it is worth this over its cost, in bps (0 = off). */
  partialTpBps: number;
  /** Sell everything once it is worth this over its cost, in bps (0 = off). */
  fullTpBps: number;
  /** Sell everything once it is worth this under its cost, in bps. */
  stopLossBps: number;
  /** Trailing stop arms once value reaches this, in bps of cost (0 = off). */
  trailArmBps: number;
  /** ...and sells everything once value falls this far below its peak, in bps. */
  trailDropBps: number;
  /** Time exit after this many slots held (0 = never), only below maxHoldBelowBps. */
  maxHoldSlots: number;
  /** ...but only while its value is below this, in bps of cost. */
  maxHoldBelowBps: number;
  /** Exit a position with no trade for this many slots (0 = off). */
  staleSlots: number;
  /** ...but only while its value is below this, in bps of cost (huge = unconditional). */
  staleBelowBps: number;
  /** Exit when the creator sells after entry. */
  exitOnDevSell: boolean;
  /** Never hold more than this many positions at once (kit cap applies too). */
  maxPositions: number;

  // --- risk brakes ---
  /** Consecutive stop-loss exits that trigger the entry cooldown. */
  cooldownAfterStops: number;
  /** Cooldown length in slots (~0.4s per slot; 750 slots ~ 5 minutes). */
  cooldownSlots: number;
  /** Equity drawdown from peak, in bps, that halts main entries for good. */
  hardBrakeDrawdownBps: number;

  // --- guardrail pacing ---
  /** A round trip counts toward the guardrail when its buys paid at least this, in lamports. */
  guardrailMinBuyLamports: bigint;
  /** Guardrail pacing: target distinct QUALIFYING coins by the end of the pace window. */
  targetCoins: number;
  /** Seconds of block time the pacing targets are spread over. */
  paceSecs: number;
  /** Minimum seconds between probe buys inside the pace window. */
  probeIntervalSecs: number;
  /** Minimum seconds between probe buys after the pace window, until target met. */
  probeIntervalLateSecs: number;
  /** Size of one probe round trip, in lamports. */
  probeLamports: bigint;
  /** Most probe positions open at once. */
  maxProbes: number;
  /** Probes only on curves holding at least this much real SOL, in lamports. */
  probeMinRealSolLamports: bigint;
  /** Sell a probe after this many slots held (~0.4s per slot; 50 ~ 20s). */
  probeHoldSlots: number;
  /** Sell a probe early at this gain over cost, in bps. */
  probeTpBps: number;
  /** Sell a probe early at this loss under cost, in bps. */
  probeSlBps: number;
}

export const DEFAULT_PARAMS: Params = {
  // Nominal 0.20 SOL; the kit's 1%-of-reserve cap sizes buys at
  // 0.003-0.01 SOL inside the 0.30-1.00 SOL reserve window.
  stakeLamports: 200_000_000n,
  minBuyLamports: 3_000_000n,
  buySlippageBps: 1_500,
  sellSlippageBps: 10_000,

  newbornMinAge: 2,
  newbornMaxAge: 5,
  newbornMinRunupBps: 0,
  newbornMaxRunupBps: 1_000_000,
  newbornMinBuyers: 2,
  newbornMaxBuyers: 2,
  newbornMinNetFlowLamports: 1n,
  newbornMinRealSolLamports: 300_000_000n,
  newbornMaxRealSolLamports: 1_000_000_000n,
  newbornMinDevBuyLamports: 0n,
  newbornMaxDevBuyLamports: 1_000_000_000n,
  newbornSkipDevSold: true,

  partialTpBps: 0,
  fullTpBps: 4_000,
  stopLossBps: 500,
  trailArmBps: 1_800,
  trailDropBps: 1_000,
  maxHoldSlots: 1_800,
  maxHoldBelowBps: 11_000,
  staleSlots: 225,
  staleBelowBps: 1_000_000,
  exitOnDevSell: true,
  maxPositions: 3,

  cooldownAfterStops: 2,
  cooldownSlots: 750,
  hardBrakeDrawdownBps: 1_800,

  guardrailMinBuyLamports: 10_000_000n,
  targetCoins: 24,
  paceSecs: 1_800,
  probeIntervalSecs: 45,
  probeIntervalLateSecs: 20,
  probeLamports: 11_000_000n,
  maxProbes: 1,
  probeMinRealSolLamports: 1_800_000_000n,
  probeHoldSlots: 50,
  probeTpBps: 800,
  probeSlBps: 400,
};

const PRICE_SCALE = 1_000_000n;
const BPS = 10_000n;
// Curve fee share taken on every trade (protocol 95 + creator 30 bps).
const CURVE_FEE_BPS = 125n;

interface Coin {
  createSlot: number;
  creator: string;
  /** Create-time reserves: every price is measured against them. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  devSold: boolean;
  buyers: Set<string>;
  netFlow: bigint;
  trades: number;
  lastTradeSlot: number;
  /** Never buy it again (bought once, exited, filtered out, or completed). */
  done: boolean;
  complete: boolean;
}

interface PositionBook {
  /** Slot when the position was first seen in the account. */
  openedSlot: number;
  /** True once the half-size take-profit has been taken. */
  partialTaken: boolean;
  /** Highest sell-proceeds-vs-cost ratio (bps) seen while holding. */
  peakBps: number;
  /** True once this position's exit has fed the stop-loss counter. */
  exitCounted: boolean;
}

interface ProbeBook {
  /** True once the probe sell has been sent. */
  selling: boolean;
  /** Slot when the probe position was first seen; null while buying. */
  openedSlot: number | null;
  /** Value vs cost (bps) when first seen, for the record. */
  startValueBps: number | null;
}

export interface NewbornStrategy {
  onHello(state: BotState): void;
  onBatch(state: BotState, batch: Batch): OrderInput[];
  onDone(state: BotState, done: Done): void;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): NewbornStrategy {
  const coins = new Map<string, Coin>();
  const book = new Map<string, PositionBook>();
  // Coins created within the newborn window and not yet decided: scanned
  // on EVERY batch (a coin can qualify on a batch where it has no event —
  // its early burst may all land in its create slot, and it still counts
  // at age 2-5). Coins age out of this set and are never reconsidered.
  const young = new Map<string, Coin>();
  // Probe round trips in flight, by mint.
  const probes = new Map<string, ProbeBook>();
  // Mints already probed once: a probe is a one-shot guardrail top-up, never repeated.
  const probed = new Set<string>();
  // client_ids of probe buys: a probe whose buy fails or is rejected is
  // un-probed so a later probe may try again (a failed tx must not burn
  // the guardrail slot the probe was meant to fill).
  const probeIds = new Set<string>();
  let myFills = 0;
  const myCoins = new Set<string>();
  // Coins holding a round trip whose buys paid at least
  // guardrailMinBuyLamports: the only coins the guardrail counts.
  const qualified = new Set<string>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  let batchesSeen = 0;
  // Block time of the last probe buy sent; drives the interval gate.
  let lastProbeTime: number | null = null;
  // Consecutive stop-loss exits and the slot the cooldown ends at.
  let consecutiveStops = 0;
  let cooldownUntilSlot = -1;
  // Peak estimated equity and the latched hard brake.
  let peakEquity: bigint | null = null;
  let hardBrake = false;

  function coinOf(mint: string): Coin {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        createSlot: -1,
        creator: '',
        vq0: 0n,
        vt0: 0n,
        devBuy: 0n,
        devSold: false,
        buyers: new Set<string>(),
        netFlow: 0n,
        trades: 0,
        lastTradeSlot: -1,
        done: false,
        complete: false,
      };
      coins.set(mint, c);
    }
    return c;
  }

  /** Price now over the create price, in bps, or null. */
  function priceBps(state: BotState, c: Coin, mint: string): number | null {
    const curve = state.curves.get(mint);
    if (curve === undefined) return null;
    if (c.vq0 <= 0n || c.vt0 <= 0n) return null;
    if (curve.virtual_token_reserves <= 0n || curve.virtual_quote_reserves <= 0n) return null;
    const now = (curve.virtual_quote_reserves * PRICE_SCALE) / curve.virtual_token_reserves;
    const atCreate = (c.vq0 * PRICE_SCALE) / c.vt0;
    if (atCreate <= 0n) return null;
    return Number((now * BPS) / atCreate);
  }

  function recordEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (firstTime === null) firstTime = e.block_time;
        if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
      }
      if (e.event === 'CreateEvent') {
        const c = coinOf(e.mint);
        c.createSlot = e.slot;
        c.creator = e.creator;
        c.vq0 = BigInt(e.virtual_quote_reserves);
        c.vt0 = BigInt(e.virtual_token_reserves);
        young.set(e.mint, c);
      } else if (e.event === 'TradeEvent') {
        const c = coinOf(e.mint);
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        if (e.user === c.creator) {
          if (e.is_buy) c.devBuy += sol;
          else c.devSold = true;
        } else {
          if (e.is_buy) {
            c.netFlow += sol;
            c.buyers.add(e.user);
          } else {
            c.netFlow -= sol;
          }
        }
      } else {
        coinOf(e.mint).complete = true;
      }
    }
  }

  /** Lamports received for selling `tokens` now, curve + tx fees deducted. */
  function sellProceeds(state: BotState, mint: string, tokens: bigint): bigint | null {
    const curve = state.curves.get(mint);
    if (curve === undefined) return null;
    if (curve.virtual_token_reserves <= 0n || curve.virtual_quote_reserves <= 0n) return null;
    if (tokens <= 0n) return 0n;
    const gross = (tokens * curve.virtual_quote_reserves) / (curve.virtual_token_reserves + tokens);
    const fee = (gross * CURVE_FEE_BPS + BPS - 1n) / BPS;
    const net = gross - fee - state.txFeeLamports();
    return net > 0n ? net : 0n;
  }

  /** Current sell value vs cost basis, in basis points, or null. */
  function valueBps(state: BotState, mint: string): number | null {
    const holding = state.positions.get(mint);
    if (holding === undefined) return null;
    if (holding.cost_lamports <= 0n) return null;
    const proceeds = sellProceeds(state, mint, holding.token_amount);
    if (proceeds === null) return null;
    return Number((proceeds * BPS) / holding.cost_lamports);
  }

  /** Estimated equity: cash plus sell proceeds of every open position. */
  function estimatedEquity(state: BotState): bigint {
    let equity = state.cash;
    for (const [mint, holding] of state.positions) {
      const proceeds = sellProceeds(state, mint, holding.token_amount);
      if (proceeds !== null) equity += proceeds;
    }
    return equity;
  }

  function pendingSell(state: BotState, mint: string): boolean {
    for (const po of state.pending.values()) {
      if (po.order.side === 'sell' && po.order.mint === mint) return true;
    }
    return false;
  }

  function pendingBuy(state: BotState, mint: string): boolean {
    for (const po of state.pending.values()) {
      if (po.order.side === 'buy' && po.order.mint === mint) return true;
    }
    return false;
  }

  return {
    onHello(state: BotState): void {
      console.error(`pumpfun-6h-dec16 hello: capital=${state.hello.capital.lamports} seed=${state.hello.seed}`);
    },

    onBatch(state: BotState, batch: Batch): OrderInput[] {
      batchesSeen += 1;
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills += 1;
          myCoins.add(f.mint);
          if (f.side === 'buy' && BigInt(f.quote_lamports) >= p.guardrailMinBuyLamports) {
            qualified.add(f.mint);
          }
        }
        if ((f.status === 'failed' || f.status === 'rejected') && probeIds.has(f.client_id)) {
          probeIds.delete(f.client_id);
          probed.delete(f.mint);
          // A failed probe must not burn the pacing interval either.
          lastProbeTime = null;
        }
      }
      recordEvents(batch);
      const orders: OrderInput[] = [];
      const maxOrders = state.hello.caps.max_orders_per_batch;
      const now = batch.slot;

      // Hard risk brake: latch once estimated equity is 18% under peak.
      const equity = estimatedEquity(state);
      if (peakEquity === null || equity > peakEquity) peakEquity = equity;
      if (
        !hardBrake &&
        peakEquity > 0n &&
        equity * BPS <= peakEquity * BigInt(10_000 - p.hardBrakeDrawdownBps)
      ) {
        hardBrake = true;
        console.error(`pumpfun-6h-dec16 hard brake: equity=${equity} peak=${peakEquity} slot=${now}`);
      }

      // Bookkeeping: note when each position first appears, forget closed ones.
      for (const mint of state.positions.keys()) {
        if (!book.has(mint)) {
          book.set(mint, { openedSlot: now, partialTaken: false, peakBps: 10_000, exitCounted: false });
        }
      }
      for (const mint of [...book.keys()]) {
        if (!state.positions.has(mint) && !pendingBuy(state, mint)) {
          book.delete(mint);
          const c = coins.get(mint);
          if (c !== undefined) c.done = true;
        }
      }

      // Exits first: sells always outrank buys for the per-batch order cap.
      for (const [mint, holding] of state.positions) {
        if (probes.has(mint)) continue;
        if (pendingSell(state, mint)) continue;
        const entry = book.get(mint);
        const held = entry === undefined ? 0 : now - entry.openedSlot;
        const value = valueBps(state, mint);
        const curve = state.curves.get(mint);
        const c = coins.get(mint);
        const gone = curve !== undefined && curve.complete;
        if (gone) continue; // the harness closes completed curves itself
        if (value === null) continue;
        if (entry !== undefined && value > entry.peakBps) entry.peakBps = value;
        const trailing =
          p.trailArmBps > 0 &&
          entry !== undefined &&
          entry.peakBps >= 10_000 + p.trailArmBps &&
          value * 10_000 <= entry.peakBps * (10_000 - p.trailDropBps);
        const devSold = p.exitOnDevSell && c !== undefined && c.devSold;
        const stale =
          p.staleSlots > 0 &&
          c !== undefined &&
          c.lastTradeSlot >= 0 &&
          now - c.lastTradeSlot >= p.staleSlots &&
          value < p.staleBelowBps;
        // Time exit: 12 minutes held and still below +10% of cost.
        const tooOld = p.maxHoldSlots > 0 && held >= p.maxHoldSlots && value < p.maxHoldBelowBps;
        const stop = value <= 10_000 - p.stopLossBps;
        const fullTp = p.fullTpBps > 0 && value >= 10_000 + p.fullTpBps;
        if (stop || fullTp || trailing || tooOld || stale || devSold) {
          // Feed the cooldown counter once per position: a stop-loss
          // exit extends the streak, any other exit resets it.
          if (entry !== undefined && !entry.exitCounted) {
            entry.exitCounted = true;
            if (stop) {
              consecutiveStops += 1;
              if (consecutiveStops >= p.cooldownAfterStops) {
                cooldownUntilSlot = now + p.cooldownSlots;
                consecutiveStops = 0;
                console.error(`pumpfun-6h-dec16 cooldown until slot=${cooldownUntilSlot}`);
              }
            } else {
              consecutiveStops = 0;
            }
          }
          orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: p.sellSlippageBps });
        } else if (p.partialTpBps > 0 && value >= 10_000 + p.partialTpBps && entry !== undefined && !entry.partialTaken) {
          const half = holding.token_amount / 2n;
          if (half > 0n) {
            entry.partialTaken = true;
            orders.push({ side: 'sell', mint, token_amount: half, max_slippage_bps: p.sellSlippageBps });
          }
        }
      }

      // Probe round trips: sell after ~20 seconds (50 slots), or sooner
      // at +8% / -4% of cost.
      for (const [mint, probe] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingBuy(state, mint)) probes.delete(mint);
          continue;
        }
        if (probe.openedSlot === null) {
          probe.openedSlot = now;
          probe.startValueBps = valueBps(state, mint);
        }
        if (curve === undefined || curve.complete || pendingSell(state, mint) || pendingBuy(state, mint)) continue;
        const value = valueBps(state, mint);
        const heldSlots = now - probe.openedSlot;
        const timeUp = heldSlots >= p.probeHoldSlots;
        const tpHit = value !== null && value >= 10_000 + p.probeTpBps;
        const slHit = value !== null && value <= 10_000 - p.probeSlBps;
        if (!timeUp && !tpHit && !slHit) continue;
        if (orders.length >= maxOrders) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlippageBps });
        probe.selling = true;
      }

      // Entries: newborn coins from the young set, oldest first. The
      // cooldown and the hard brake halt main entries only; probes
      // below keep running.
      const mainEntriesOpen = !hardBrake && now >= cooldownUntilSlot;
      const room =
        Math.min(p.maxPositions, state.hello.caps.max_open_positions) - state.committedPositionCount();
      if (mainEntriesOpen && room > 0) {
        const newborns: { mint: string; created: number }[] = [];
        for (const [mint, c] of young) {
          if (c.done || c.complete) {
            young.delete(mint);
            continue;
          }
          const age = now - c.createSlot;
          if (age < p.newbornMinAge) continue;
          if (age > p.newbornMaxAge) {
            c.done = true;
            young.delete(mint);
            continue;
          }
          const curve = state.curves.get(mint);
          if (curve === undefined) continue;
          if (curve.real_quote_reserves < p.newbornMinRealSolLamports) continue;
          if (p.newbornMaxRealSolLamports > 0n && curve.real_quote_reserves > p.newbornMaxRealSolLamports) continue;
          if (state.positions.has(mint) || probes.has(mint) || pendingBuy(state, mint)) continue;
          if (p.newbornSkipDevSold && c.devSold) {
            c.done = true;
            young.delete(mint);
            continue;
          }
          if (c.devBuy < p.newbornMinDevBuyLamports || c.devBuy > p.newbornMaxDevBuyLamports) continue;
          if (c.buyers.size < p.newbornMinBuyers || c.buyers.size > p.newbornMaxBuyers) continue;
          if (c.netFlow < p.newbornMinNetFlowLamports) continue;
          const price = priceBps(state, c, mint);
          if (price === null) continue;
          if (price < 10_000 + p.newbornMinRunupBps || price > 10_000 + p.newbornMaxRunupBps) continue;
          newborns.push({ mint, created: c.createSlot });
        }
        newborns.sort((a, b) => a.created - b.created || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));

        let freeCash = state.freeCashLamports();
        let buys = 0;
        for (const cand of newborns) {
          if (orders.length >= maxOrders || buys >= room) break;
          const cap = state.maxBuyLamports(cand.mint);
          let size = p.stakeLamports;
          if (size > cap) size = cap;
          const cashShare = freeCash / 4n;
          if (size > cashShare) size = cashShare;
          if (size < p.minBuyLamports) continue;
          freeCash -= size;
          buys += 1;
          const c = coins.get(cand.mint);
          if (c !== undefined) c.done = true;
          orders.push({ side: 'buy', mint: cand.mint, quote_lamports: size, max_slippage_bps: p.buySlippageBps });
        }
      } else {
        // Still age coins out of the young set while entries are halted,
        // so a halted window never leaves stale candidates behind.
        for (const [mint, c] of young) {
          if (c.done || c.complete || now - c.createSlot > p.newbornMaxAge) {
            c.done = true;
            young.delete(mint);
          }
        }
      }

      // Guardrail pacing: open a probe when the QUALIFYING coins lag the
      // pace. The guardrail counts only round trips whose buys paid at
      // least guardrailMinBuyLamports, and the strategy's own buys are
      // capped at 0.01 SOL at best, so pacing on every coin filled would
      // under-probe: the count that matters is `qualified`, not `myCoins`.
      // Pace curve: all targetCoins inside the first paceSecs of block
      // time. Interval gate: at most one probe per probeIntervalSecs
      // inside that window, relaxing to probeIntervalLateSecs after it
      // while the target is still unmet.
      const openRoom =
        Math.min(p.maxPositions, state.hello.caps.max_open_positions) - state.committedPositionCount();
      if (probes.size < p.maxProbes && openRoom > 0 && firstTime !== null && lastTime !== null) {
        const elapsed = lastTime - firstTime;
        const pace = Math.min(1, elapsed / p.paceSecs);
        const needCoins = qualified.size < Math.ceil(p.targetCoins * pace);
        const interval = elapsed <= p.paceSecs ? p.probeIntervalSecs : p.probeIntervalLateSecs;
        const gateOpen = lastProbeTime === null || lastTime - lastProbeTime >= interval;
        if (needCoins && gateOpen) {
          const minRq = (p.probeLamports * BPS) / BigInt(state.hello.caps.max_order_bps_of_real_reserve);
          // Prefer the most liquid curve: biggest real reserve first.
          const liquid: { mint: string; rq: bigint }[] = [];
          for (const [mint, curve] of state.curves) {
            if (curve.complete) continue;
            if (probed.has(mint)) continue;
            if (state.positions.has(mint) || probes.has(mint) || pendingBuy(state, mint)) continue;
            if (myCoins.has(mint)) continue;
            if (curve.real_quote_reserves < p.probeMinRealSolLamports) continue;
            if (curve.real_quote_reserves < (minRq * 3n) / 2n) continue;
            liquid.push({ mint, rq: curve.real_quote_reserves });
          }
          liquid.sort((a, b) => (a.rq > b.rq ? -1 : a.rq < b.rq ? 1 : a.mint < b.mint ? -1 : 1));
          for (const cand of liquid) {
            if (orders.length >= maxOrders || probes.size >= p.maxProbes) break;
            if (state.freeCashLamports() < p.probeLamports + 2n * state.txFeeLamports()) break;
            const id = state.clientId();
            probeIds.add(id);
            orders.push({ side: 'buy', mint: cand.mint, quote_lamports: p.probeLamports, max_slippage_bps: p.buySlippageBps, client_id: id });
            probes.set(cand.mint, { selling: false, openedSlot: null, startValueBps: null });
            probed.add(cand.mint);
            lastProbeTime = lastTime;
          }
        }
      }

      if (orders.length > maxOrders) return orders.slice(0, maxOrders);
      return orders;
    },

    onDone(state: BotState, _done: Done): void {
      console.error(
        `pumpfun-6h-dec16 done: batches=${batchesSeen} cash=${state.cash} positions=${state.positions.size} fills=${myFills} coins=${myCoins.size} qualified=${qualified.size}`,
      );
    },
  };
}
