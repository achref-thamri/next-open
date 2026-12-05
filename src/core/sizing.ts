import { cents, multiplyCents, type Cents } from "./money.js";
import type { Side } from "./types.js";

export interface SizingInput {
    equity: Cents;
    /** Fraction of equity; 0 means exit the position. */
    targetWeight: number;
    /** Shares held now (0 when not held). */
    currentQty: number;
    limitPrice: Cents;
}

export interface SizedOrder {
    side: Side;
    qty: number;
}

/**
 * Whole-share order that moves the position to its target weight at the limit price.
 * Buys round down, but any target above zero means at least one share: on a small account a share often costs more
 * than the target, and the risk rules still cap the position. A zero target sells everything.
 * Returns undefined when no whole-share change is needed.
 */
export function sizeOrder({ equity, targetWeight, currentQty, limitPrice }: SizingInput): SizedOrder | undefined {
    if (limitPrice <= 0) throw new RangeError(`Limit price must be positive, got ${limitPrice}`);
    if (!Number.isSafeInteger(currentQty) || currentQty < 0) {
        throw new RangeError(`Current quantity must be a whole number of shares, got ${currentQty}`);
    }
    const targetValue = Math.max(0, equity * Math.max(0, targetWeight));
    const targetQty = targetValue > 0 ? Math.max(1, Math.floor(targetValue / limitPrice + 1e-9)) : 0;

    if (targetQty > currentQty) return { side: "buy", qty: targetQty - currentQty };
    if (targetQty < currentQty) return { side: "sell", qty: currentQty - targetQty };
    return undefined;
}

/** Whether one share costs no more than a full position, so a buy can get at least one whole share. */
export function oneShareFits(price: Cents, equity: Cents, maxPositionWeight: number): boolean {
    return price <= equity * maxPositionWeight;
}

/**
 * Limit price relative to the previous close: buys at most `gapPct` above it (rounded down),
 * sells at least `gapPct` below it (rounded up), so Next Open never chases an overnight gap.
 */
export function limitPrice(previousClose: Cents, side: Side, gapPct: number): Cents {
    return side === "buy"
        ? multiplyCents(previousClose, 1 + gapPct, "down")
        : multiplyCents(previousClose, 1 - gapPct, "up");
}

export interface BracketPrices {
    stopLossPrice: Cents;
    takeProfitPrice: Cents;
}

/**
 * Stop-loss and take-profit prices for a buy. They are measured from the previous close, the best guess at the entry
 * price when the order is placed; the limit sits a gap above it, and measuring from there would put the stop too close.
 * Both legs stay at least one cent away from the limit, as the broker requires.
 */
export function bracketPrices(
    previousClose: Cents,
    limit: Cents,
    stopLossPct: number,
    takeProfitPct: number,
): BracketPrices {
    const stop = multiplyCents(previousClose, 1 - stopLossPct, "down");
    const take = multiplyCents(previousClose, 1 + takeProfitPct, "up");
    return {
        stopLossPrice: cents(Math.max(1, Math.min(stop, limit - 1))),
        takeProfitPrice: cents(Math.max(take, limit + 1)),
    };
}

/** The broker's stop leg sits this many stop distances below the previous close, at most 50%. */
const BACKSTOP_MULTIPLE = 2;
const MAX_BACKSTOP = 0.5;

/**
 * Distance of the broker's stop-loss leg. The stop itself is checked against the close in the evening
 * (`withCloseStops`); the leg only catches a crash, or a day the evening job doesn't run.
 */
export function backstopPct(stopLossPct: number): number {
    return Math.max(stopLossPct, Math.min(MAX_BACKSTOP, BACKSTOP_MULTIPLE * stopLossPct));
}

/** A stop closer than this many typical daily moves gets hit by ordinary noise. */
const MIN_STOP_DAILY_MOVES = 3.5;
const MAX_FLOOR = 0.25;

/**
 * The model's stop-loss distance, widened to at least 3.5 typical daily moves (capped at 25%) so ordinary swings
 * don't stop a position out. A wider stop means a smaller position through the risk-per-trade rule.
 */
export function stopFloor(stopLossPct: number, dailyVolatility: number | undefined): number {
    if (dailyVolatility === undefined) return stopLossPct;
    return Math.max(stopLossPct, Math.min(MAX_FLOOR, MIN_STOP_DAILY_MOVES * dailyVolatility));
}
