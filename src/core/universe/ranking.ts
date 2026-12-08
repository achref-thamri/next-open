import type { Candidate } from "../types.js";

/** How unusual today's move is: absolute return weighted by relative volume. */
export function moveScore(candidate: Pick<Candidate, "changePct" | "relativeVolume">): number {
    return Math.abs(candidate.changePct) * candidate.relativeVolume;
}

/**
 * The LLM's shortlist: holdings first (never cut), half the rest to the strongest uptrends, then news, then the
 * biggest moves. Ties break by ticker so runs repeat exactly.
 */
export function rankCandidates(candidates: readonly Candidate[], max: number): Candidate[] {
    const holdings = candidates.filter((candidate) => candidate.isHolding).sort(byTicker);
    const others = candidates.filter((candidate) => !candidate.isHolding);
    const slots = Math.max(0, max - holdings.length);

    const trend = others
        .filter((candidate) => candidate.uptrend6m !== undefined)
        .sort((a, b) => (b.uptrend6m ?? 0) - (a.uptrend6m ?? 0) || byTicker(a, b))
        .slice(0, Math.floor(slots / 2));
    const picked = new Set(trend.map((candidate) => candidate.ticker));
    const events = others
        .filter((candidate) => !picked.has(candidate.ticker))
        .sort((a, b) => Number(b.inNews) - Number(a.inNews) || moveScore(b) - moveScore(a) || byTicker(a, b))
        .slice(0, slots - trend.length);
    return [...holdings, ...trend, ...events];
}

function byTicker(a: Candidate, b: Candidate): number {
    return a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0;
}
