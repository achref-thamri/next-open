import { cents, type Cents } from "../core/money.js";
import { DRIFT_RULES, driftSignal } from "../core/strategies/drift.js";
import type { DailyBar, Ticker, TradingDate } from "../core/types.js";
import type { BacktestData } from "../ports/backtestData.js";
import { addDays } from "./calendar.js";

const TICKERS_PER_ROUND = 500;
/** Calendar days of daily history before `from`: 20 sessions plus holidays. */
const WARM_UP_DAYS = 40;

export interface DriftBacktestOptions {
    from: TradingDate;
    to: TradingDate;
    startEquity: Cents;
    costPerSide: number;
    /** Its daily bars set the trading days. */
    benchmark: Ticker;
}

export interface DriftTrade {
    /** The day of the buy. */
    date: TradingDate;
    ticker: Ticker;
    side: "long";
    shares: number;
    entry: Cents;
    exit: Cents;
    reason: "stop" | "time" | "delisted";
    /** After costs on both sides. */
    pnl: Cents;
}

interface Signal {
    ticker: Ticker;
    volumeRatio: number;
    atr: number;
    close: Cents;
}

interface Holding {
    shares: number;
    entry: Cents;
    stop: number;
    entryIndex: number;
    entryDate: TradingDate;
    lastClose: Cents;
    bars: Map<TradingDate, DailyBar>;
}

interface PendingBuy {
    signal: Signal;
    shares: number;
    limit: number;
}

/**
 * Each evening the day's events fill the free slots, best volume ratio first; buys fill at the next open within
 * 1% of the close. Holdings sell at the next open after a close below the stop or after 10 sessions.
 */
export async function runDriftBacktest(
    data: BacktestData,
    options: DriftBacktestOptions,
    onDay?: (date: TradingDate, equity: Cents) => void,
): Promise<{ curve: { date: TradingDate; equity: Cents }[]; trades: DriftTrade[] }> {
    const { from, to, costPerSide } = options;
    const historyFrom = addDays(from, -WARM_UP_DAYS);
    const sessions = ((await data.dailyBars([options.benchmark], historyFrom, to)).get(options.benchmark) ?? []).map(
        (bar) => bar.date,
    );
    const signals = await signalsByDate(data, historyFrom, from, to);

    const curve: { date: TradingDate; equity: Cents }[] = [];
    const trades: DriftTrade[] = [];
    const holdings = new Map<Ticker, Holding>();
    const sells = new Map<Ticker, DriftTrade["reason"]>();
    let buys: PendingBuy[] = [];
    let cash: number = options.startEquity;

    const sell = (ticker: Ticker, holding: Holding, price: number, reason: DriftTrade["reason"]) => {
        const exit = cents(Math.round(price));
        const cost = Math.round(costPerSide * (holding.entry + exit) * holding.shares);
        cash += holding.shares * exit - Math.round(costPerSide * exit * holding.shares);
        trades.push({
            date: holding.entryDate,
            ticker,
            side: "long",
            shares: holding.shares,
            entry: holding.entry,
            exit,
            reason,
            pnl: cents((exit - holding.entry) * holding.shares - cost),
        });
        holdings.delete(ticker);
        sells.delete(ticker);
    };

    for (const [index, date] of sessions.entries()) {
        if (date < from || date > to) continue;

        for (const [ticker, reason] of sells) {
            const holding = holdings.get(ticker);
            const bar = holding?.bars.get(date);
            if (holding && bar) sell(ticker, holding, bar.open, reason);
        }
        for (const buy of buys) {
            const bars = await barsOf(data, buy.signal.ticker, historyFrom, to);
            const bar = bars.get(date);
            if (!bar || bar.open > buy.limit || holdings.has(buy.signal.ticker)) continue;
            const spend = buy.shares * bar.open;
            const cost = Math.round(costPerSide * spend);
            if (spend + cost > cash) continue;
            cash -= spend + cost;
            holdings.set(buy.signal.ticker, {
                shares: buy.shares,
                entry: bar.open,
                stop: bar.open - DRIFT_RULES.stopAtrMultiple * buy.signal.atr,
                entryIndex: index,
                entryDate: date,
                lastClose: bar.close,
                bars,
            });
        }

        for (const [ticker, holding] of holdings) {
            const bar = holding.bars.get(date);
            if (bar) holding.lastClose = bar.close;
            else if (![...holding.bars.keys()].some((day) => day > date)) {
                sell(ticker, holding, holding.lastClose, "delisted");
                continue;
            }
            if (bar && bar.close <= holding.stop) sells.set(ticker, "stop");
            else if (index - holding.entryIndex + 1 >= DRIFT_RULES.holdDays) sells.set(ticker, "time");
        }
        const equity = cents(
            Math.round(cash + [...holdings.values()].reduce((sum, item) => sum + item.shares * item.lastClose, 0)),
        );
        curve.push({ date, equity });
        onDay?.(date, equity);

        const free = DRIFT_RULES.positions - (holdings.size - sells.size);
        buys = (signals.get(date) ?? [])
            .filter((signal) => !holdings.has(signal.ticker))
            .slice(0, Math.max(0, free))
            .flatMap((signal) => {
                const limit = signal.close * (1 + DRIFT_RULES.maxEntryGap);
                const shares = Math.floor((equity * DRIFT_RULES.weight) / limit);
                return shares > 0 ? [{ signal, shares, limit }] : [];
            });
    }
    return { curve, trades };
}

/** Events per day from `from` on, best volume ratio first. */
async function signalsByDate(
    data: BacktestData,
    historyFrom: TradingDate,
    from: TradingDate,
    to: TradingDate,
): Promise<Map<TradingDate, Signal[]>> {
    const result = new Map<TradingDate, Signal[]>();
    const tickers = await data.tickers();
    for (let i = 0; i < tickers.length; i += TICKERS_PER_ROUND) {
        const round = tickers.slice(i, i + TICKERS_PER_ROUND);
        const [split, raw] = await Promise.all([
            data.dailyBars(round, historyFrom, to, "split"),
            data.dailyBars(round, historyFrom, to),
        ]);
        for (const [ticker, bars] of split) {
            const rawCloses = new Map((raw.get(ticker) ?? []).map((bar) => [bar.date, bar.close]));
            for (let day = DRIFT_RULES.averageDays; day < bars.length; day++) {
                const bar = bars[day];
                const rawClose = bar && rawCloses.get(bar.date);
                if (!bar || bar.date < from || rawClose === undefined) continue;
                const hit = driftSignal(bars.slice(day - DRIFT_RULES.averageDays, day + 1), rawClose);
                if (!hit) continue;
                const list = result.get(bar.date) ?? [];
                list.push({ ticker, ...hit, close: bar.close });
                result.set(bar.date, list);
            }
        }
    }
    for (const list of result.values()) {
        list.sort((a, b) => b.volumeRatio - a.volumeRatio || (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0));
    }
    return result;
}

async function barsOf(
    data: BacktestData,
    ticker: Ticker,
    from: TradingDate,
    to: TradingDate,
): Promise<Map<TradingDate, DailyBar>> {
    const bars = (await data.dailyBars([ticker], from, to, "split")).get(ticker) ?? [];
    return new Map(bars.map((bar) => [bar.date, bar]));
}
