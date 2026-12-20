import { Bot as TelegramClient, GrammyError, HttpError } from "grammy";
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { retrySends } from "../retrySends.js";

type Reply = "ok" | "network" | { error_code: number; retry_after?: number };

/** A Telegram client whose API answers with `replies` in turn, recording the methods called and the waits. */
function scriptedTelegram(replies: Reply[]) {
    const telegram = new TelegramClient("123:abc");
    const methods: string[] = [];
    const waits: number[] = [];
    telegram.api.config.use((_prev, method) => {
        methods.push(method);
        const reply = replies.shift() ?? "ok";
        if (reply === "network") throw new HttpError(`Network request for '${method}' failed!`, new Error("ETIMEDOUT"));
        const response =
            reply === "ok"
                ? { ok: true, result: { message_id: 1, date: 0, chat: { id: 42, type: "private" } } }
                : {
                      ok: false,
                      error_code: reply.error_code,
                      description: `error ${reply.error_code}`,
                      parameters: reply.retry_after === undefined ? undefined : { retry_after: reply.retry_after },
                  };
        // grammY types each reply by the method called; one stand-in for every method can't be typed.
        return Promise.resolve(response as never);
    });
    telegram.api.config.use(
        retrySends(pino({ level: "silent" }), {
            attempts: 3,
            random: () => 1,
            sleep: (ms) => {
                waits.push(ms);
                return Promise.resolve();
            },
        }),
    );
    return { telegram, methods, waits };
}

describe("retrySends", () => {
    it("sends again after a network failure", async () => {
        const { telegram, methods } = scriptedTelegram(["network", "ok"]);

        await telegram.api.sendMessage(42, "weekly report");

        expect(methods).toEqual(["sendMessage", "sendMessage"]);
    });

    it("retries a 5xx and waits as long as a 429 asks", async () => {
        const { telegram, methods, waits } = scriptedTelegram([
            { error_code: 502 },
            { error_code: 429, retry_after: 7 },
            "ok",
        ]);

        await telegram.api.sendMessage(42, "weekly report");

        expect(methods).toHaveLength(3);
        expect(waits[1]).toBe(7000);
    });

    it("gives up after the last attempt with Telegram's own error", async () => {
        const { telegram, methods } = scriptedTelegram(["network", "network", "network"]);

        await expect(telegram.api.sendMessage(42, "weekly report")).rejects.toBeInstanceOf(HttpError);
        expect(methods).toHaveLength(3);
    });

    it("hands back the last 5xx as a GrammyError when every attempt fails", async () => {
        const { telegram } = scriptedTelegram([{ error_code: 500 }, { error_code: 500 }, { error_code: 503 }]);

        const error: unknown = await telegram.api.sendMessage(42, "x").catch((e: unknown) => e);

        expect(error).toBeInstanceOf(GrammyError);
        expect(error).toMatchObject({ error_code: 503 });
    });

    it("doesn't retry a request Telegram rejected", async () => {
        const { telegram, methods } = scriptedTelegram([{ error_code: 400 }]);

        await expect(telegram.api.sendMessage(42, "x")).rejects.toBeInstanceOf(GrammyError);
        expect(methods).toHaveLength(1);
    });

    it("leaves polling to its own recovery", async () => {
        const { telegram, methods } = scriptedTelegram(["network"]);

        await expect(telegram.api.getUpdates()).rejects.toBeInstanceOf(HttpError);
        expect(methods).toEqual(["getUpdates"]);
    });
});
