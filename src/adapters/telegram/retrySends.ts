import { HttpError, type Transformer } from "grammy";
import { TransientError } from "../../lib/errors.js";
import type { Logger } from "../../lib/logger.js";
import { retry, type RetryOptions } from "../../lib/retry.js";

const DEFAULT_ATTEMPTS = 4;

/**
 * Retries Telegram calls that failed on the network, a 429 or a 5xx, so one blip doesn't lose a report. Polling is
 * left out: it has its own recovery. A retry after a lost response can send a message twice, which beats losing it.
 */
export function retrySends(logger: Logger, options: RetryOptions = {}): Transformer {
    const attempts = options.attempts ?? DEFAULT_ATTEMPTS;
    return (prev, method, payload, signal) => {
        if (method === "getUpdates") return prev(method, payload, signal);
        return retry(
            async (attempt) => {
                // On the last attempt Telegram's own answer or error goes back to the caller unchanged.
                const last = attempt >= attempts;
                try {
                    const response = await prev(method, payload, signal);
                    if (!last && !response.ok && (response.error_code === 429 || response.error_code >= 500)) {
                        const waitS = response.parameters?.retry_after;
                        throw new TransientError(response.description, waitS === undefined ? undefined : waitS * 1000);
                    }
                    return response;
                } catch (error) {
                    if (!last && error instanceof HttpError) {
                        throw new TransientError(error.message, undefined, { cause: error });
                    }
                    throw error;
                }
            },
            {
                ...options,
                attempts,
                onRetry: (error, attempt, delayMs) => {
                    logger.warn({ err: error.message, method, attempt, delayMs }, "retrying Telegram call");
                },
            },
        );
    };
}
