import * as zod from "zod";
import { dollarsToCents } from "../../core/money.js";
import {
    isTicker,
    newYorkInstant,
    tradingDateOf,
    type DailyBar,
    type IntradayBar,
    type Ticker,
    type TradingDate,
} from "../../core/types.js";
import type { Adjustment, MarketData, TradableAsset } from "../../ports/marketData.js";
import type { News, NewsItem } from "../../ports/news.js";
import type { AlpacaClient } from "./client.js";

/** Symbols per bars request; keeps URLs short. */
const SYMBOLS_PER_REQUEST = 100;
/** Intraday requests cover one short window, so more symbols fit in a page. */
const INTRADAY_SYMBOLS_PER_REQUEST = 1000;
/** Names of funds, notes and other listings that aren't operating companies. */
const NOT_A_COMPANY =
    /\b(ETF|ETN|FUND|TRUST|SHARES|ISHARES|SPDR|PROSHARES|DIREXION|INDEX|NOTES?|WARRANTS?|UNITS?|RIGHTS?|PREFERRED|DEPOSITARY RECEIPT|ACQUISITION)\b/i;
/** Exchanges that list mostly funds; stocks delisted from them are kept. */
const FUND_EXCHANGES = new Set(["ARCA", "BATS"]);
/** The free plan refuses SIP data newer than 15 minutes. */
const SIP_DELAY_MS = 16 * 60_000;
const NEWS_PAGE_SIZE = 50;

const assetsSchema = zod.array(
    zod.object({
        symbol: zod.string(),
        name: zod.string(),
        exchange: zod.string(),
        status: zod.string(),
        tradable: zod.boolean(),
    }),
);

const barSchema = zod.object({
    t: zod.string(),
    o: zod.number(),
    h: zod.number(),
    l: zod.number(),
    c: zod.number(),
    v: zod.number(),
});
const barsSchema = zod.object({
    bars: zod.record(zod.string(), zod.array(barSchema)).nullish(),
    next_page_token: zod.string().nullish(),
});

const newsSchema = zod.object({
    news: zod.array(
        zod.object({
            id: zod.number(),
            headline: zod.string(),
            summary: zod.string().nullish(),
            source: zod.string(),
            created_at: zod.string(),
            symbols: zod.array(zod.string()),
        }),
    ),
    next_page_token: zod.string().nullish(),
});

/** Assets and bars from Alpaca. Daily bars always use the SIP feed: IEX volume is ~2% of the real figure. */
export class AlpacaMarketData implements MarketData {
    constructor(
        private readonly client: AlpacaClient,
        private readonly now: () => Date = () => new Date(),
    ) {}

    async listTradableAssets(): Promise<TradableAsset[]> {
        const assets = await this.client.trading("/v2/assets", assetsSchema, {
            query: { status: "active", asset_class: "us_equity" },
        });
        return assets
            .filter((asset) => asset.tradable && asset.status === "active" && isTicker(asset.symbol))
            .map((asset) => ({ ticker: asset.symbol as Ticker, exchange: asset.exchange, name: asset.name }));
    }

    /** Active and delisted US stocks, for backtests that must include companies that no longer trade. */
    async listHistoricalAssets(): Promise<TradableAsset[]> {
        const assets = await this.client.trading("/v2/assets", assetsSchema, {
            query: { status: "all", asset_class: "us_equity" },
        });
        return assets
            .filter(
                (asset) =>
                    isTicker(asset.symbol) &&
                    !NOT_A_COMPANY.test(asset.name) &&
                    (asset.status !== "active" || !FUND_EXCHANGES.has(asset.exchange)),
            )
            .map((asset) => ({ ticker: asset.symbol as Ticker, exchange: asset.exchange, name: asset.name }));
    }

    async getDailyBars(
        tickers: readonly Ticker[],
        from: TradingDate,
        to: TradingDate,
        adjustment: Adjustment = "all",
    ): Promise<Map<Ticker, DailyBar[]>> {
        const raw = await this.fetchBars(tickers, newYorkInstant(from, "00:00"), newYorkInstant(to, "23:59"), {
            timeframe: "1Day",
            feed: "sip",
            batch: SYMBOLS_PER_REQUEST,
            adjustment,
        });
        const result = new Map<Ticker, DailyBar[]>();
        for (const [ticker, bars] of raw) {
            result.set(
                ticker,
                bars.map(toBar).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
            );
        }
        return result;
    }

    async getIntradayBars(
        tickers: readonly Ticker[],
        from: Date,
        to: Date,
        timeframe: "1Min" | "5Min",
        feed: "sip" | "iex",
        adjustment: Adjustment = "all",
    ): Promise<Map<Ticker, IntradayBar[]>> {
        const raw = await this.fetchBars(tickers, from, to, {
            timeframe,
            feed,
            batch: INTRADAY_SYMBOLS_PER_REQUEST,
            adjustment,
        });
        const result = new Map<Ticker, IntradayBar[]>();
        for (const [ticker, bars] of raw) {
            result.set(
                ticker,
                bars
                    .map(toIntradayBar)
                    .filter((bar) => bar.time < to)
                    .sort((a, b) => a.time.getTime() - b.time.getTime()),
            );
        }
        return result;
    }

    /** Pages through /v2/stocks/bars, never asking SIP for the last 15 minutes. */
    private async fetchBars(
        tickers: readonly Ticker[],
        start: Date,
        until: Date,
        options: { timeframe: string; feed: "sip" | "iex"; batch: number; adjustment: Adjustment },
    ): Promise<Map<Ticker, AlpacaBar[]>> {
        const result = new Map<Ticker, AlpacaBar[]>();
        const latest = new Date(this.now().getTime() - SIP_DELAY_MS);
        const end = options.feed === "sip" && until > latest ? latest : until;
        if (end <= start) return result;

        for (let i = 0; i < tickers.length; i += options.batch) {
            const symbols = tickers.slice(i, i + options.batch);
            let pageToken: string | undefined;
            do {
                const page = await this.client.data("/v2/stocks/bars", barsSchema, {
                    symbols,
                    timeframe: options.timeframe,
                    start: start.toISOString(),
                    end: end.toISOString(),
                    feed: options.feed,
                    adjustment: options.adjustment,
                    limit: 10_000,
                    page_token: pageToken,
                });
                for (const [symbol, bars] of Object.entries(page.bars ?? {})) {
                    const list = result.get(symbol as Ticker) ?? [];
                    list.push(...bars.filter(fitsInCents));
                    result.set(symbol as Ticker, list);
                }
                pageToken = page.next_page_token ?? undefined;
            } while (pageToken);
        }
        return result;
    }
}

type AlpacaBar = zod.output<typeof barSchema>;

/** Split adjustment scales old prices of serial reverse-splitters past what cents can hold; those bars are dropped. */
function fitsInCents(bar: AlpacaBar): boolean {
    return Math.max(bar.o, bar.h, bar.l, bar.c) * 100 < Number.MAX_SAFE_INTEGER;
}

function toIntradayBar(bar: AlpacaBar): IntradayBar {
    return {
        time: new Date(bar.t),
        open: dollarsToCents(bar.o),
        high: dollarsToCents(bar.h),
        low: dollarsToCents(bar.l),
        close: dollarsToCents(bar.c),
        volume: bar.v,
    };
}

function toBar(bar: AlpacaBar): DailyBar {
    return {
        date: tradingDateOf(new Date(bar.t)),
        open: dollarsToCents(bar.o),
        high: dollarsToCents(bar.h),
        low: dollarsToCents(bar.l),
        close: dollarsToCents(bar.c),
        volume: bar.v,
    };
}

/** Market news from Alpaca (Benzinga). */
export class AlpacaNews implements News {
    constructor(private readonly client: AlpacaClient) {}

    async getNews(query: {
        since: Date;
        until: Date;
        tickers?: readonly Ticker[];
        limit: number;
    }): Promise<NewsItem[]> {
        if (query.tickers?.length === 0) return [];
        const items: NewsItem[] = [];
        let pageToken: string | undefined;
        do {
            const page = await this.client.data("/v1beta1/news", newsSchema, {
                start: query.since.toISOString(),
                end: query.until.toISOString(),
                symbols: query.tickers,
                limit: Math.min(NEWS_PAGE_SIZE, query.limit - items.length),
                sort: "desc",
                include_content: false,
                exclude_contentless: true,
                page_token: pageToken,
            });
            for (const n of page.news) {
                items.push({
                    id: String(n.id),
                    headline: n.headline,
                    summary: n.summary ?? "",
                    source: n.source,
                    createdAt: new Date(n.created_at),
                    tickers: n.symbols.filter(isTicker),
                });
            }
            pageToken = page.next_page_token ?? undefined;
        } while (pageToken && items.length < query.limit);
        return items.slice(0, query.limit);
    }
}
