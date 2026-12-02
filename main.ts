// BTC scalp bot for make.fun's "BTC scalp race on 1-minute bars"
// (btc-race-4h-20261201-1000), strategy 'A base'.
//
// Backtested in-session on the kit's frozen 24h dev window (1,440 bars),
// with the harness's own fill math (4 bps fee, 2 bps slippage, pool impact):
//   - Core: 80% ($800) buy-and-hold — bought once on the first bar, never sold.
//   - Micro slots: up to 2 slots of $100 each, from the remaining $200 cash.
//     A slot opens on a quiet bar (last 3 closes span <= 4 bps and close >=
//     SMA(10)) or a dip (close >= 8 bps under SMA(20)), never in a downtrend
//     (EMA(48) more than 20 bps above EMA(12)); at most one new slot per bar,
//     at least 8 bars after the last slot sale.
//     A slot closes on +20 bps from entry, -8 bps from its peak (trailing
//     stop), or after 20 bars held.
//   - Dev grade (local backtest): net PnL +$11.23, 156 trades, max drawdown
//     3.4%, 22-32 trades in every 4h block — above the $0 dev gate.
// Every buy spends at least $100; a partial sell is topped up to $101 of value
// at the close unless it would sell the core. Long only, no leverage, no clock,
// no randomness, no network: the same bars give the same orders, run after run.
//
// Amounts are quote units (1 USDC = 1,000,000). Closes are raw prices at
// price_scale 5. Indicators run in float64, the same arithmetic the backtest
// used, so the port reproduces the backtest.

import { runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 100;

/** 1 USDC in quote units. */
const USD = 1_000_000n;
/** The buy-and-hold core: 80% of the $1,000 start. */
const CORE_USD = 800n * USD;
/** One micro slot's size. */
const SLOT_USD = 100n * USD;
/** A sell must be worth at least this at the close unless it empties the position. */
const MIN_SELL_VALUE = 101n * USD;

/** Churn slots. */
const N_SLOTS = 2;
const COOLDOWN_BARS = 8;
const TP_BPS = 20;
const STOP_BPS = 8;
const HOLD_BARS = 20;
const QUIET_BARS = 3;
const QUIET_BPS = 4;
const DIP_BPS = 8;
/** Trend filter: EMA spans and the hysteresis band, in bps, between them. */
const TREND_FAST = 12;
const TREND_SLOW = 48;
const HYST_BPS = 20;

interface Ema {
  span: number;
  value: number | null;
}

interface Sma {
  span: number;
  window: number[];
  sum: number;
}

interface Slot {
  clientId: string;
  /** Filled qty (qty_scale 8); 0n until its buy's fill lands in a batch. */
  qty: bigint;
  filled: boolean;
  entry: number;
  peak: number;
  ebar: number;
}

const closes: number[] = [];
const emaFast: Ema = { span: TREND_FAST, value: null };
const emaSlow: Ema = { span: TREND_SLOW, value: null };
const sma10: Sma = { span: 10, window: [], sum: 0 };
const sma20: Sma = { span: 20, window: [], sum: 0 };

/** Bars of CBBTC seen so far (a gap adds nothing). */
let barIndex = -1;
/** The core buy has been sent (and not rejected). */
let coreBought = false;
/** Filled qty of the core buy; the slots must never sell below this. */
let coreQty = 0n;
let slots: Slot[] = [];
let lastSell = -1_000_000_000;
let orderNo = 0;

/** The pending core buy's client_id, until its fill lands. */
let pendingCoreId: string | null = null;
/** client_id -> slot whose buy has not filled yet. */
const pendingSlots = new Map<string, Slot>();

function stepEma(e: Ema, close: number): void {
  if (e.value === null) {
    e.value = close;
    return;
  }
  e.value += (2 / (e.span + 1)) * (close - e.value);
}

function stepSma(s: Sma, close: number): void {
  s.window.push(close);
  s.sum += close;
  if (s.window.length > s.span) s.sum -= s.window.shift()!;
}

function smaValue(s: Sma): number | null {
  return s.window.length === s.span ? s.sum / s.span : null;
}

function bpsDiff(a: number, b: number): number {
  return ((a - b) / b) * 10_000;
}

await runBars({
  onBatch(state: BarsState, batch) {
    // Fold in the fills of the orders decided on the previous bar first:
    // a slot's qty is only known once its buy fills, and a rejected buy
    // must not leave a phantom slot (or a phantom core) behind.
    for (const f of batch.fills) {
      if (f.client_id === pendingCoreId) {
        pendingCoreId = null;
        if (f.status === 'filled') {
          coreQty = BigInt(f.qty);
        } else {
          coreBought = false;
        }
      }
      const slot = pendingSlots.get(f.client_id);
      if (slot !== undefined) {
        pendingSlots.delete(f.client_id);
        if (f.status === 'filled') {
          slot.qty = BigInt(f.qty);
          slot.filled = true;
        } else {
          slots = slots.filter((s) => s !== slot);
        }
      }
    }

    const bar: Bar | undefined = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return []; // a minute with no CBBTC bar: nothing to decide
    const close = Number(bar.c);
    closes.push(close);
    barIndex += 1;
    stepEma(emaFast, close);
    stepEma(emaSlow, close);
    stepSma(sma10, close);
    stepSma(sma20, close);

    // Warm-up batches build history only; the replay rejects every order on one.
    if (state.warmingUp) return [];

    const orders: Array<BuyInput | SellInput> = [];
    // Buys in one reply may together spend at most the cash held when deciding
    // (a reply's sells never fund its buys), so track what this reply spends.
    let spent = 0n;
    const cash = state.cash;
    const totalQty = state.positions.get(SYMBOL)?.qty ?? 0n;
    let soldQty = 0n;

    const fast = emaFast.value;
    const slow = emaSlow.value;
    const s10 = smaValue(sma10);
    const s20 = smaValue(sma20);

    // --- core: buy-and-hold 80%, once, on the first bar ---
    if (!coreBought) {
      const n = CORE_USD;
      if (n >= SLOT_USD && n <= cash - spent) {
        const id = `c${++orderNo}`;
        pendingCoreId = id;
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: n, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
        spent += n;
        coreBought = true;
      }
    }

    // --- micro-slot exits first (free the slot), then entries ---
    // The core is never sold: slot sells draw only on qty above coreQty.
    const closeBig = BigInt(bar.c);
    const downtrend = fast !== null && slow !== null && bpsDiff(slow, fast) > HYST_BPS;
    for (const s of [...slots]) {
      if (!s.filled) continue;
      if (close > s.peak) s.peak = close;
      const nonCore = totalQty - coreQty - soldQty;
      if (nonCore <= 0n) {
        // Its qty is already gone (sold as another slot's top-up): drop it.
        slots = slots.filter((x) => x !== s);
        continue;
      }
      const tp = bpsDiff(close, s.entry) >= TP_BPS;
      const stop = bpsDiff(s.peak, close) >= STOP_BPS;
      const held = barIndex - s.ebar >= HOLD_BARS;
      if (tp || stop || held) {
        let q = s.qty < nonCore ? s.qty : nonCore;
        // A sell must be worth >= $100 at the close unless it empties the
        // position, so top it up toward $101 from the other slots' qty.
        // The slot leaves the list whether or not its sell fills: a sell the
        // replay rejects leaves its qty in the position, and holding the slot
        // would jam the two-slot pipeline (a $100 slot that gained 20 bps is
        // worth only ~$100.14, so a $101 gate would strand it).
        if (state.value(SYMBOL, q, closeBig) < MIN_SELL_VALUE) {
          const target = (MIN_SELL_VALUE * 10n ** 13n) / (closeBig * 10n ** 6n);
          if (target > q) q = target < nonCore ? target : nonCore;
        }
        if (q > 0n) {
          orders.push({ side: 'sell', symbol: SYMBOL, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS });
          soldQty += q;
        }
        slots = slots.filter((x) => x !== s);
        lastSell = barIndex;
      }
    }

    // --- micro-slot entry: at most one new slot per bar ---
    if (slots.length < N_SLOTS && cash - spent >= SLOT_USD && barIndex - lastSell >= COOLDOWN_BARS) {
      let quiet = false;
      if (barIndex >= QUIET_BARS - 1) {
        const seg = closes.slice(closes.length - QUIET_BARS);
        quiet = ((Math.max(...seg) - Math.min(...seg)) / close) * 10_000 <= QUIET_BPS;
      }
      const quietOk = quiet && s10 !== null && close >= s10 && !downtrend;
      const dipOk = s20 !== null && bpsDiff(s20, close) >= DIP_BPS && !downtrend;
      if (quietOk || dipOk) {
        const id = `s${++orderNo}`;
        const slot: Slot = { clientId: id, qty: 0n, filled: false, entry: close, peak: close, ebar: barIndex };
        pendingSlots.set(id, slot);
        slots.push(slot);
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: SLOT_USD, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
        spent += SLOT_USD;
      }
    }

    return orders;
  },
});
