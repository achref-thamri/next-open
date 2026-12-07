import { percent, signedPercent } from "../core/format.js";
import { dollarsToCents, formatCents } from "../core/money.js";
import { isTicker, tradingDateOf } from "../core/types.js";
import { OPEN_ORDER_STATUSES } from "../ports/broker.js";
import type { AppDeps } from "./deps.js";
import { putBackTakeProfit } from "./executeAtOpen.js";
import { performance, reportText } from "./report.js";
import { withComparison, withPickScores } from "./strategyReport.js";
import { syncBroker } from "./sync.js";

/** Every owner command. The help reply and the Telegram command menu are both built from this list. */
export const COMMANDS = [
    { command: "status", description: "Account, positions and state" },
    { command: "report", description: "Performance vs benchmark and the go-live gate" },
    { command: "why", usage: "/why TICKER", description: "The latest reasoning for a ticker" },
    { command: "stop", description: "Halt trading and cancel open entry and exit orders (stop-losses stay)" },
    { command: "resume", description: "Allow trading again" },
    { command: "golive", description: "Confirm live trading (live mode only, gate must pass)" },
];

export const HELP = [
    "Commands:",
    ...COMMANDS.map((entry) => `${entry.usage ?? `/${entry.command}`}: ${entry.description}`),
].join("\n");

/** Handles one owner command and returns the reply. Messages from any other chat get no reply. */
export async function handleCommand(
    deps: AppDeps,
    message: { chatId: number; text: string },
): Promise<string | undefined> {
    if (message.chatId !== deps.config.ownerChatId) return undefined;
    const [command = "", ...args] = message.text.trim().split(/\s+/);
    switch (command.toLowerCase().replace(/@.*$/, "")) {
        case "/status":
            return status(deps);
        case "/stop":
            return stop(deps);
        case "/resume":
            return resume(deps);
        case "/report":
            return withPickScores(
                deps,
                await withComparison(deps, reportText(await performance(deps, (await syncBroker(deps)).positions))),
            );
        case "/why":
            return why(deps, args[0]);
        case "/golive":
            return goLive(deps);
        default:
            return HELP;
    }
}

async function status(deps: AppDeps): Promise<string> {
    const { account, positions } = await syncBroker(deps);
    const settings = await deps.repos.settings.get();
    const openOrders = await deps.broker.listOpenOrders();
    const pending = await deps.repos.proposals.list({ statuses: ["pending"] });
    const lines = [
        `Mode: ${deps.config.mode}${deps.config.mode === "live" && !settings.liveConfirmed ? " (not confirmed, send /golive)" : ""}`,
        `Trading: ${settings.halted ? `⛔ halted (${settings.haltReason ?? "no reason"})` : "✅ active"}`,
        `Equity ${formatCents(account.equity)} · cash ${formatCents(account.cash)} · today ${signedPercent(account.previousCloseEquity > 0 ? account.equity / account.previousCloseEquity - 1 : 0)}`,
        ...(deps.config.risk.reservedCashUsd > 0
            ? [`Not counted above: ${formatCents(dollarsToCents(deps.config.risk.reservedCashUsd))} reserved cash`]
            : []),
        positions.length === 0 ? "No positions." : `Positions (${positions.length}):`,
        ...positions.map(
            (position) =>
                `• ${position.ticker} ${position.qty} @ ${formatCents(position.avgEntryPrice)} → ${formatCents(position.currentPrice)} (${signedPercent(position.avgEntryPrice > 0 ? position.currentPrice / position.avgEntryPrice - 1 : 0)})`,
        ),
        `Open orders: ${openOrders.length} · pending approvals: ${pending.length}`,
    ];
    return lines.join("\n");
}

/**
 * Halts trading and cancels open entries and exits. A take-profit moved to a sell price goes back to its own price.
 * Protective bracket legs stay; nothing is sold.
 */
async function stop(deps: AppDeps): Promise<string> {
    await deps.repos.settings.update({ halted: true, haltReason: "manual /stop" });
    const open = await deps.broker.listOpenOrders();
    const toCancel = open.filter(
        (brokerOrder) =>
            (brokerOrder.role === "entry" || brokerOrder.role === "exit") && brokerOrder.filledQty < brokerOrder.qty,
    );
    for (const order of toCancel) await deps.broker.cancelOrder(order.id);
    let putBack = 0;
    for (const record of await deps.repos.orders.list({ statuses: OPEN_ORDER_STATUSES })) {
        const order = record.takeProfitPrice && (await deps.broker.getOrderByClientId(record.clientOrderId));
        if (order && (await putBackTakeProfit(deps, record, order))) putBack++;
    }
    const stopped = toCancel.length + putBack;
    deps.logger.warn({ cancelled: toCancel.length, putBack }, "trading halted by owner");
    return `⛔ Trading halted. Cancelled ${stopped} open order${stopped === 1 ? "" : "s"}; stop-losses stay in place. Send /resume to start again.`;
}

async function resume(deps: AppDeps): Promise<string> {
    const settings = await deps.repos.settings.get();
    if (!settings.halted) return "Trading is already active.";
    await deps.repos.settings.update({ halted: false, haltReason: undefined });
    deps.logger.warn("trading resumed by owner");
    return "✅ Trading resumed from the next run.";
}

async function why(deps: AppDeps, raw: string | undefined): Promise<string> {
    const ticker = raw?.toUpperCase();
    if (!ticker || !isTicker(ticker)) return "Usage: /why TICKER";
    const decision = await deps.repos.decisions.latestForTicker(ticker);
    if (!decision) return `No decisions for ${ticker} yet.`;
    return [
        `${ticker} on ${decision.tradeDate}: ${decision.action} to ${percent(decision.targetWeight)} of equity, confidence ${decision.confidence}/5`,
        `Stop −${percent(decision.stopLossPct)} · target +${percent(decision.takeProfitPct)} · horizon ${decision.horizonDays} days`,
        decision.reasoning,
    ].join("\n");
}

/** Live trading needs TRADING_MODE=live and a passing go-live gate; this records the owner's confirmation. */
async function goLive(deps: AppDeps): Promise<string> {
    if (deps.config.mode !== "live") {
        return "Refused: Next Open runs in paper mode. Set TRADING_MODE=live with live keys and restart first.";
    }
    const settings = await deps.repos.settings.get();
    if (settings.liveConfirmed) return "Live trading is already confirmed.";
    const perf = await performance(deps, (await syncBroker(deps)).positions);
    if (!perf.gate.pass) return `Refused: the go-live gate has not passed.\n\n${reportText(perf)}`;
    await deps.repos.settings.update({ liveConfirmed: true });
    deps.logger.warn({ date: tradingDateOf(deps.clock.now()) }, "live trading confirmed by owner");
    return "✅ Live trading confirmed. Orders still need your approval each evening.";
}
