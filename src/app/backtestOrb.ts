import { cents, type Cents } from "../core/money.js";
import {
    ORB_RULES,
    orbEligible,
    selectStocksInPlay,
    simulateOrbTrade,
    type OpeningRow,
    type OrbTrade,
} from "../core/strategies/orb.js";
import { toTradingDate, tradingDateOf, type IntradayBar, type Ticker, type TradingDate } from "../core/types.js";
import type { BacktestData } from "../ports/backtestData.js";
import { addDays } from "./calendar.js";

/** Daily bars loaded per round, so a decade of history for every stock never sits in memory at once. */
const TICKERS_PER_ROUND = 500;
/** Calendar days of daily history before `from`: enough for 14 sessions plus holidays. */
const WARM_UP_DAYS = 40;

export interface OrbBacktestOptions {
    from: TradingDate;
    to: TradingDate;
    feed: "sip" | "iex";
    startEquity: Cents;
    costPerSide: number;
    /** Its daily bars set the trading days. */
    benchmark: Ticker;
}

export interface OrbBacktestResult {
    curve: { date: TradingDate; equity: Cents }[];
    trades: (OrbTrade & { date: TradingDate })[];
}

/** `wanted`, or yesterday in New York if that is earlier: today's bars are incomplete and would be cached as final. */
export function lastCompleteDay(now: Date, wanted: string): TradingDate {
    const yesterday = addDays(tradingDateOf(now), -1);
    return wanted < yesterday ? toTradingDate(wanted) : yesterday;
}

/** Each day: the eligible stocks, the 20 in play by opening volume, one simulated trade each. */
export async function runOrbBacktest(
    data: BacktestData,
    options: OrbBacktestOptions,
    onDay?: (date: TradingDate, equity: Cents) => void,
): Promise<OrbBacktestResult> {
    const { from, to, feed } = options;
    const historyFrom = addDays(from, -WARM_UP_DAYS);
    const benchmarkBars = (await data.dailyBars([options.benchmark], historyFrom, to)).get(options.benchmark) ?? [];
    const sessions = benchmarkBars.map((bar) => bar.date);
    const eligible = await eligibleByDate(data, historyFrom, from, to);

    const curve: OrbBacktestResult["curve"] = [];
    const trades: OrbBacktestResult["trades"] = [];
    let equity = options.startEquity;
    for (const [index, date] of sessions.entries()) {
        if (date < from || date > to) continue;
        const earlier = sessions.slice(Math.max(0, index - ORB_RULES.lookbackDays), index);
        const candidates = eligible.get(date) ?? new Map<Ticker, number>();
        const rows =
            earlier.length === ORB_RULES.lookbackDays ? await openingRows(data, date, earlier, candidates, feed) : [];
        const picks = selectStocksInPlay(rows);
        const byTicker = new Map(rows.map((row) => [row.ticker, row]));
        const sessionBars = picks.length > 0 ? await data.sessionBars(date, picks) : new Map<Ticker, IntradayBar[]>();
        let pnl = 0;
        for (const ticker of picks) {
            const row = byTicker.get(ticker);
            const atr = candidates.get(ticker);
            const bars = sessionBars.get(ticker);
            if (!row || atr === undefined || !bars) continue;
            const trade = simulateOrbTrade({
                ticker,
                firstBar: row.firstBar,
                bars,
                atr,
                equity,
                costPerSide: options.costPerSide,
            });
            if (!trade) continue;
            trades.push({ ...trade, date });
            pnl += trade.pnl;
        }
        equity = cents(equity + pnl);
        curve.push({ date, equity });
        onDay?.(date, equity);
    }
    return { curve, trades };
}

/** For each day from `from` on, the tickers that pass the universe test, with their ATR in cents. */
async function eligibleByDate(
    data: BacktestData,
    historyFrom: TradingDate,
    from: TradingDate,
    to: TradingDate,
): Promise<Map<TradingDate, Map<Ticker, number>>> {
    const result = new Map<TradingDate, Map<Ticker, number>>();
    const tickers = await data.tickers();
    for (let i = 0; i < tickers.length; i += TICKERS_PER_ROUND) {
        const daily = await data.dailyBars(tickers.slice(i, i + TICKERS_PER_ROUND), historyFrom, to);
        for (const [ticker, bars] of daily) {
            for (let day = 1; day < bars.length; day++) {
                const bar = bars[day];
                if (!bar || bar.date < from) continue;
                const pass = orbEligible(bars.slice(Math.max(0, day - ORB_RULES.lookbackDays - 1), day), bar.open);
                if (!pass) continue;
                const today = result.get(bar.date) ?? new Map<Ticker, number>();
                today.set(ticker, pass.atr);
                result.set(bar.date, today);
            }
        }
    }
    return result;
}

/** Today's opening bar and the average of the 14 before it, for candidates with all 14. */
async function openingRows(
    data: BacktestData,
    date: TradingDate,
    earlier: readonly TradingDate[],
    candidates: ReadonlyMap<Ticker, number>,
    feed: "sip" | "iex",
): Promise<OpeningRow[]> {
    const tickers = [...candidates.keys()];
    if (tickers.length === 0) return [];
    const today = await data.firstBars(date, tickers, feed);
    const present = tickers.filter((ticker) => today.has(ticker));
    const totals = new Map<Ticker, { volume: number; days: number }>();
    for (const day of earlier) {
        for (const [ticker, bar] of await data.firstBars(day, present, feed)) {
            const total = totals.get(ticker) ?? { volume: 0, days: 0 };
            totals.set(ticker, { volume: total.volume + bar.volume, days: total.days + 1 });
        }
    }
    return present.flatMap((ticker) => {
        const firstBar = today.get(ticker);
        const total = totals.get(ticker);
        if (!firstBar || total?.days !== earlier.length) return [];
        return [{ ticker, firstBar, avgFirstBarVolume: total.volume / total.days }];
    });
}
