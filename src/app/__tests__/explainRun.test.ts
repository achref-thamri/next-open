import { describe, expect, it } from "vitest";
import { toTradingDate } from "../../core/types.js";
import { explainRun } from "../explainRun.js";
import { harness, type Harness } from "./harness.js";

async function failedRun(h: Harness, id: string, startedAt: string, error: string): Promise<void> {
    await h.repos.runs.start({
        id,
        type: "execute_at_open",
        tradeDate: toTradingDate(startedAt.slice(0, 10)),
        startedAt: new Date(startedAt),
    });
    await h.repos.runs.finish(id, { status: "failed", finishedAt: new Date(startedAt), error });
}

describe("explainRun", () => {
    it("lists the unexplained failures, newest first, when no run is named", async () => {
        const h = harness();
        await failedRun(h, "run-a", "2026-11-17T14:30:00Z", "Telegram 504");
        await failedRun(h, "run-b", "2026-12-07T14:30:00Z", "2 of 4 orders hit an error");

        expect(await explainRun(h.repos, undefined)).toEqual({
            ok: true,
            text: [
                "Unexplained failures, newest first:",
                "run-b  execute_at_open  2026-12-07  2 of 4 orders hit an error",
                "run-a  execute_at_open  2026-11-17  Telegram 504",
                "Once the cause is fixed, run this again with the run's id.",
            ].join("\n"),
        });
    });

    it("says so when there is nothing to explain", async () => {
        expect(await explainRun(harness().repos, undefined)).toEqual({ ok: true, text: "No unexplained failures." });
    });

    it("marks a failed run explained, so the go-live gate stops counting it", async () => {
        const h = harness();
        await failedRun(h, "run-b", "2026-12-07T14:30:00Z", "2 of 4 orders hit an error");

        expect(await explainRun(h.repos, "run-b")).toEqual({
            ok: true,
            text: "Run run-b (execute_at_open, 2026-12-07) is marked explained.",
        });
        expect(await h.repos.runs.unexplainedFailures()).toEqual([]);
    });

    it("refuses a run that is unknown, did not fail or is already explained", async () => {
        const h = harness();
        await failedRun(h, "run-b", "2026-12-07T14:30:00Z", "boom");
        await explainRun(h.repos, "run-b");

        for (const id of ["run-b", "nope"]) {
            expect(await explainRun(h.repos, id)).toEqual({
                ok: false,
                text: `No unexplained failed run with id ${id}.`,
            });
        }
    });
});
