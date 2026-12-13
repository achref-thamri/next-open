import type { RiskLimits } from "../config/schema.js";
import { signedPercent } from "../core/format.js";
import { cents, formatCents, type Cents } from "../core/money.js";
import { runRiskChecks, simulatePortfolio } from "../core/risk/index.js";
import { asBrokerState, portfolioValue, simulateDay, type VirtualPortfolio } from "../core/simulation.js";
import { bracketPrices, oneShareFits } from "../core/sizing.js";
import { momentumDecisions, momentumRules } from "../core/strategies/momentum.js";
import type { Candidate, DailyBar, Decision, Ticker, TradingDate } from "../core/types.js";
import { rankCandidates } from "../core/universe/ranking.js";
import type { NewsItem } from "../ports/news.js";
import type { ShadowAccount, ShadowOrder, StrategyId } from "../ports/repositories.js";
import { promptInput, sizeDecisions, withStopFloors, withTimeStops } from "./analysisShared.js";
import { weekOf } from "./buildLiquidList.js";
import { addDays } from "./calendar.js";
import type { AppDeps } from "./deps.js";
import { buildPrompt } from "./prompt.js";
import type { BrokerState } from "./sync.js";
import { validateDecisions } from "./validateDecisions.js";

/** What the evening run already gathered, shared by every strategy. */
export interface ShadowContext {
    runId: string;
    asOf: TradingDate;
    tradeDate: TradingDate;
    /** Every candidate built tonight, including the shadow portfolios' holdings. */
    candidates: ReadonlyMap<Ticker, Candidate>;
    /** Candidates that pass the universe filters. */
    eligible: readonly Candidate[];
    /** A year of daily bars (at least three months for momentum). */
    history: ReadonlyMap<Ticker, DailyBar[]>;
    marketNews: NewsItem[];
    contextTickers: Ticker[];
    newsSince: Date;
    /** Starting value of a new virtual portfolio: the real account's equity, so all start equal. */
    startEquity: Cents;
    /** Tonight's decisions for the real account; empty when its run failed. */
    liveDecisions: readonly Decision[];
    /** Next earnings report per ticker, as the real account's prompt sees it. */
    earnings?: ReadonlyMap<Ticker, TradingDate>;
}

interface ShadowStrategy {
    id: Exclude<StrategyId, "claude">;
    name: string;
    limits(risk: RiskLimits): RiskLimits;
    /** Check the stop-loss against the close only, instead of the day's low. */
    stopAtClose?: boolean;
    decide(
        deps: AppDeps,
        ctx: ShadowContext,
        account: ShadowAccount,
        state: BrokerState,
        limits: RiskLimits,
    ): Promise<Decision[]>;
}

const PATIENT_STYLE = `This portfolio is managed patiently. Hold positions for weeks to months and let the protective \
orders handle normal swings. Open a new position only on a clear, lasting reason, at most two a week. Sell only \
when the reason for holding is gone. When in doubt, hold. This replaces the one-to-two-week horizon above: no \
position is sold here for being held too long, and the take-profit can be wide.`;

/** Time-exit sells what is still held this long after buying, about 20 trading days. */
const TIME_EXIT_DAYS = 28;

export const SHADOW_STRATEGIES: readonly ShadowStrategy[] = [
    {
        id: "claude_patient",
        name: "Patient LLM",
        limits: (risk) => ({ ...risk, maxOrdersPerDay: Math.min(risk.maxOrdersPerDay, 3) }),
        decide: patientDecisions,
    },
    {
        id: "momentum",
        name: "Momentum rule",
        limits: (risk) => risk,
        decide: (_deps, ctx, _account, state, limits) => {
            const holdings = new Set(state.positions.map((position) => position.ticker));
            // Rebalance on the last trading day of the week, and on the first run.
            const rebalance = weekOf(ctx.tradeDate) !== weekOf(ctx.asOf) || holdings.size === 0;
            if (!rebalance) return Promise.resolve([]);
            const rules = momentumRules(limits);
            const affordable = ctx.eligible.filter((candidate) =>
                oneShareFits(candidate.close, state.account.equity, rules.targetWeight),
            );
            return Promise.resolve(momentumDecisions(affordable, ctx.history, holdings, rules));
        },
    },
    {
        id: "claude_close_stop",
        name: "Close-stop LLM",
        limits: (risk) => risk,
        stopAtClose: true,
        decide: (_deps, ctx, _account, state) => Promise.resolve(copiedDecisions(ctx, state)),
    },
    {
        id: "claude_time_exit",
        name: "Time-exit LLM",
        limits: (risk) => risk,
        decide: (_deps, ctx, account, state) => {
            const copied = copiedDecisions(ctx, state);
            const decided = new Set(copied.map((decision) => decision.ticker));
            const expired = account.portfolio.positions.filter(
                (virtualPosition) =>
                    !decided.has(virtualPosition.ticker) &&
                    addDays(virtualPosition.openedOn, TIME_EXIT_DAYS) < ctx.asOf,
            );
            return Promise.resolve([...copied, ...expired.map((virtualPosition) => timeExit(virtualPosition.ticker))]);
        },
    },
    {
        id: "random",
        name: "Random pick",
        limits: (risk) => risk,
        stopAtClose: true,
        decide: (deps, ctx, account, state, limits) =>
            Promise.resolve(randomDecisions(deps, ctx, account, state, limits)),
    },
];

/**
 * The real account's buys, each swapped for a random stock from the list the LLM chose from, with the same size,
 * stop and target. Stalled positions are sold by the real account's rule. Seeded by date, so a rerun picks the same.
 */
function randomDecisions(
    deps: AppDeps,
    ctx: ShadowContext,
    account: ShadowAccount,
    state: BrokerState,
    limits: RiskLimits,
): Decision[] {
    const held = new Set(state.positions.map((position) => position.ticker));
    const pool = rankCandidates(
        ctx.eligible
            .filter(
                (candidate) =>
                    !held.has(candidate.ticker) &&
                    oneShareFits(candidate.close, state.account.equity, limits.maxPositionWeight),
            )
            .map((candidate) => ({ ...candidate, isHolding: false })),
        deps.config.universe.maxCandidates,
    ).map((candidate) => candidate.ticker);
    const random = seededRandom(ctx.asOf);
    const buys: Decision[] = [];
    for (const live of ctx.liveDecisions) {
        if (live.action !== "buy") continue;
        const [ticker] = pool.splice(Math.floor(random() * pool.length), 1);
        if (ticker === undefined) break;
        buys.push({ ...live, ticker, reasoning: `Random pick in place of ${live.ticker}.` });
    }
    const holds = state.positions.map((position) => holdDecision(position.ticker));
    const openDates = new Map(
        account.portfolio.positions.map((virtualPosition) => [virtualPosition.ticker, virtualPosition.openedOn]),
    );
    const sells = withTimeStops(holds, state.positions, openDates, ctx.asOf, limits).filter(
        (decision) => decision.action === "sell",
    );
    return [...sells, ...withStopFloors(buys, ctx.history)];
}

function holdDecision(ticker: Ticker): Decision {
    return {
        ticker,
        action: "hold",
        targetWeight: 0,
        confidence: 3,
        stopLossPct: 0,
        takeProfitPct: 0,
        horizonDays: 0,
        reasoning: "",
    };
}

/** mulberry32 seeded from a string: the same seed gives the same numbers in [0, 1). */
function seededRandom(seed: string): () => number {
    let state = 2_166_136_261;
    for (let index = 0; index < seed.length; index++) state = Math.imul(state ^ seed.charCodeAt(index), 16_777_619);
    return () => {
        state = (state + 0x6d_2b_79_f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
}

/** The real account's buys, and its sells of what this portfolio holds. No extra LLM call. */
function copiedDecisions(ctx: ShadowContext, state: BrokerState): Decision[] {
    const held = new Set(state.positions.map((position) => position.ticker));
    return ctx.liveDecisions.filter(
        (decision) => decision.action === "buy" || (decision.action === "sell" && held.has(decision.ticker)),
    );
}

function timeExit(ticker: Ticker): Decision {
    return {
        ticker,
        action: "sell",
        targetWeight: 0,
        confidence: 3,
        stopLossPct: 0,
        takeProfitPct: 0,
        horizonDays: 0,
        reasoning: `Held more than ${TIME_EXIT_DAYS} days without hitting its stop or target.`,
    };
}

/** Tickers held by any virtual portfolio, so the evening run builds candidates for them too. */
export async function shadowHoldings(deps: AppDeps): Promise<Ticker[]> {
    const tickers: Ticker[] = [];
    for (const strategy of SHADOW_STRATEGIES) {
        const account = await deps.repos.shadow.getAccount(strategy.id);
        tickers.push(...(account?.portfolio.positions.map((virtualPosition) => virtualPosition.ticker) ?? []));
    }
    return tickers;
}

/**
 * Evening: each virtual strategy decides on its own portfolio with tonight's data, and its orders for the next
 * trading day are sized, risk-checked with the same rules and stored. One strategy failing never affects the
 * real account or the other strategies.
 */
export async function proposeShadowOrders(deps: AppDeps, ctx: ShadowContext): Promise<void> {
    for (const strategy of SHADOW_STRATEGIES) {
        try {
            await proposeFor(deps, ctx, strategy);
        } catch (error) {
            deps.logger.error({ err: error, strategy: strategy.id }, "shadow strategy failed");
        }
    }
}

async function proposeFor(deps: AppDeps, ctx: ShadowContext, strategy: ShadowStrategy): Promise<void> {
    const { repos, config, logger } = deps;
    const account = await openAccount(deps, strategy.id, ctx);
    const snapshots = await repos.shadow.snapshots(strategy.id);
    const marked: VirtualPortfolio = {
        cash: account.portfolio.cash,
        positions: account.portfolio.positions.map((virtualPosition) => ({
            ...virtualPosition,
            lastPrice: ctx.candidates.get(virtualPosition.ticker)?.close ?? virtualPosition.lastPrice,
        })),
    };
    const state = asBrokerState(marked, snapshots.at(-1)?.equity ?? account.startValue);
    const limits = strategy.limits(config.risk);

    const decisions = await strategy.decide(deps, ctx, account, state, limits);
    const closes = new Map([...ctx.candidates.values()].map((candidate) => [candidate.ticker, candidate.close]));
    const { orders, decisionOf } = sizeDecisions(decisions, closes, state, limits.maxEntryGapPct, logger);
    const checked = runRiskChecks(orders, simulatePortfolio(state.account, state.positions), {
        limits,
        universeLimits: config.universe,
        halted: false,
        account: state.account,
        securities: ctx.candidates,
    });

    const shadowOrders: ShadowOrder[] = checked.orders.flatMap(({ order, qty }) => {
        const decision = decisionOf.get(order.id);
        const close = closes.get(order.ticker);
        if (qty === 0 || !decision || close === undefined) return [];
        const legs =
            order.side === "buy"
                ? bracketPrices(close, order.limitPrice, decision.stopLossPct, decision.takeProfitPct)
                : undefined;
        return [
            {
                id: order.id,
                ticker: order.ticker,
                side: order.side,
                qty,
                limitPrice: order.limitPrice,
                stopLossPrice: legs?.stopLossPrice,
                takeProfitPrice: legs?.takeProfitPrice,
                reasoning: decision.reasoning,
                status: "pending",
            },
        ];
    });
    await repos.shadow.saveOrders(strategy.id, ctx.tradeDate, shadowOrders);
    logger.info({ strategy: strategy.id, orders: shadowOrders.length }, "shadow orders stored");
}

async function openAccount(deps: AppDeps, strategy: StrategyId, ctx: ShadowContext): Promise<ShadowAccount> {
    const existing = await deps.repos.shadow.getAccount(strategy);
    if (existing) return existing;
    await deps.repos.shadow.openAccount({
        strategy,
        portfolio: { cash: ctx.startEquity, positions: [] },
        startDate: ctx.asOf,
        startValue: ctx.startEquity,
    });
    const opened = await deps.repos.shadow.getAccount(strategy);
    if (!opened) throw new Error(`Could not open the ${strategy} portfolio`);
    return opened;
}

/** The patient LLM variant: the same data and model, its own portfolio, and a patient style. */
async function patientDecisions(
    deps: AppDeps,
    ctx: ShadowContext,
    account: ShadowAccount,
    state: BrokerState,
    limits: RiskLimits,
): Promise<Decision[]> {
    const held = new Set(state.positions.map((position) => position.ticker));
    const pool: Candidate[] = [];
    for (const c of ctx.eligible) {
        if (held.has(c.ticker) || !oneShareFits(c.close, state.account.equity, limits.maxPositionWeight)) continue;
        pool.push({ ...c, isHolding: false });
    }
    for (const ticker of held) {
        const c = ctx.candidates.get(ticker);
        if (!c) throw new Error(`No price data for ${ticker}`);
        pool.push({ ...c, isHolding: true });
    }
    const shortlist = rankCandidates(pool, deps.config.universe.maxCandidates);
    const tickerNews = await deps.news.getNews({
        since: ctx.newsSince,
        until: deps.clock.now(),
        tickers: shortlist.map((candidate) => candidate.ticker),
        limit: 100,
    });
    const prompt = buildPrompt(
        promptInput({
            asOf: ctx.asOf,
            tradeDate: ctx.tradeDate,
            state,
            shortlist,
            history: ctx.history,
            marketNews: ctx.marketNews,
            tickerNews,
            recentDecisions: [],
            openDates: new Map(
                account.portfolio.positions.map((virtualPosition) => [
                    virtualPosition.ticker,
                    virtualPosition.openedOn,
                ]),
            ),
            contextTickers: ctx.contextTickers,
            limits,
            ...(ctx.earnings ? { earnings: ctx.earnings } : {}),
            style: PATIENT_STYLE,
        }),
    );
    const result = await deps.llm.decide(prompt);
    await deps.repos.llmCalls.save(ctx.runId, result.call);
    if (!result.ok) throw new Error(`invalid LLM output: ${result.error}`);
    const validation = validateDecisions(
        result.output,
        new Set(shortlist.map((candidate) => candidate.ticker)),
        held,
        limits,
    );
    if (!validation.ok) throw new Error(`invalid LLM output: ${validation.errors.join("; ")}`);
    return withStopFloors(validation.decisions, ctx.history);
}

/**
 * End of day: simulate today's orders and protective legs for every virtual portfolio from today's bars, once
 * per day. Returns one summary line per strategy.
 */
export async function simulateShadowDay(deps: AppDeps, today: TradingDate): Promise<string[]> {
    const lines: string[] = [];
    for (const strategy of SHADOW_STRATEGIES) {
        try {
            const line = await simulateFor(deps, strategy, today);
            if (line) lines.push(line);
        } catch (error) {
            deps.logger.error({ err: error, strategy: strategy.id }, "shadow simulation failed");
            lines.push(
                `${strategy.name}: simulation failed (${error instanceof Error ? error.message : String(error)})`,
            );
        }
    }
    return lines;
}

async function simulateFor(deps: AppDeps, strategy: ShadowStrategy, today: TradingDate): Promise<string | undefined> {
    const { repos, marketData } = deps;
    const account = await repos.shadow.getAccount(strategy.id);
    if (!account) return undefined;
    if (account.lastSimulated !== undefined && account.lastSimulated >= today) return undefined;

    const orders = await repos.shadow.pendingOrders(strategy.id, today);
    const tickers = [
        ...new Set([
            ...orders.map((shadowOrder) => shadowOrder.ticker),
            ...account.portfolio.positions.map((virtualPosition) => virtualPosition.ticker),
        ]),
    ];
    const bars = new Map<Ticker, DailyBar>();
    if (tickers.length > 0) {
        for (const [ticker, list] of await marketData.getDailyBars(tickers, today, today)) {
            const bar = list.find((dailyBar) => dailyBar.date === today);
            if (bar) bars.set(ticker, bar);
        }
    }
    const result = simulateDay(account.portfolio, orders, bars, today, { stopAtClose: strategy.stopAtClose ?? false });
    const equity = portfolioValue(result.portfolio);
    await repos.shadow.recordDay({
        strategy: strategy.id,
        date: today,
        portfolio: result.portfolio,
        fills: result.fills,
        filledOrderIds: orders
            .filter((shadowOrder) => !result.unfilled.includes(shadowOrder))
            .map((filledOrder) => filledOrder.id),
        equity,
    });
    const change = account.startValue > 0 ? equity / account.startValue - 1 : 0;
    return `${strategy.name}: ${formatCents(cents(equity))} (${signedPercent(change, 2)} since start)`;
}
