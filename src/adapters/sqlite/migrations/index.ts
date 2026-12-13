import { initial } from "./001-initial.js";
import { shadowPortfolios } from "./002-shadow-portfolios.js";
import { proposalPreviousClose } from "./003-proposal-previous-close.js";
import { orderTakeProfitPrice } from "./004-order-take-profit-price.js";
import { dropRemovedStrategies } from "./005-drop-removed-strategies.js";

export interface Migration {
    /** Becomes PRAGMA user_version once applied. Versions start at 1 and increase by one. */
    version: number;
    name: string;
    sql: string;
}

/** Append only: never edit a migration that has shipped. */
export const MIGRATIONS: readonly Migration[] = [
    { version: 1, name: "initial", sql: initial },
    { version: 2, name: "shadow portfolios", sql: shadowPortfolios },
    { version: 3, name: "proposal previous close", sql: proposalPreviousClose },
    { version: 4, name: "order take-profit price", sql: orderTakeProfitPrice },
    { version: 5, name: "drop removed strategies", sql: dropRemovedStrategies },
];
