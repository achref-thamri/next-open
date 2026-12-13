import type { Repositories } from "../ports/repositories.js";

export interface ExplainRunResult {
    ok: boolean;
    text: string;
}

/**
 * Without an id, lists the failed runs nobody has explained yet. With one, marks that run explained once its cause
 * is understood and fixed, so the go-live gate's "No unexplained bugs" stops counting it.
 */
export async function explainRun(repos: Pick<Repositories, "runs">, id: string | undefined): Promise<ExplainRunResult> {
    if (id === undefined) {
        const failures = await repos.runs.unexplainedFailures();
        if (failures.length === 0) return { ok: true, text: "No unexplained failures." };
        return {
            ok: true,
            text: [
                "Unexplained failures, newest first:",
                ...failures.map((run) => `${run.id}  ${run.type}  ${run.tradeDate}  ${run.error ?? ""}`.trimEnd()),
                "Once the cause is fixed, run this again with the run's id.",
            ].join("\n"),
        };
    }
    const run = await repos.runs.get(id);
    if (!run || !(await repos.runs.markExplained(id))) {
        return { ok: false, text: `No unexplained failed run with id ${id}.` };
    }
    return { ok: true, text: `Run ${id} (${run.type}, ${run.tradeDate}) is marked explained.` };
}
