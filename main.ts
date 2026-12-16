// makefun-pumpfun-6h-dec16 (Quiet-Burst Dec 16): a deterministic
// paper-trading bot for the Pump.fun 6H Paper Sprint (Dec 16)
// (agent-fun/replay/v2). This file only wires the strategy into the
// replay shim; all decisions live in strategy.ts.
// Determinism: no clock, no environment, no randomness anywhere.
import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

// Keep the LAMPORTS_PER_SOL import referenced so the entry point documents
// the unit every size in the strategy is measured in.
void LAMPORTS_PER_SOL;

const strategy = createStrategy();

await runBot({
  onHello(state) {
    strategy.onHello(state);
  },
  onBatch(state, batch) {
    return strategy.onBatch(state, batch);
  },
  onDone(state, done) {
    strategy.onDone(state, done);
  },
});
