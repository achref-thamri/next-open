import { openDatabase } from "./adapters/sqlite/db.js";
import { createSqliteRepositories } from "./adapters/sqlite/repositories/index.js";
import { explainRun } from "./app/explainRun.js";
import { loadConfig } from "./config/index.js";

/** Lists unexplained failed runs, or marks the one whose id is given as explained. docs/operations.md has the steps. */
async function main(): Promise<void> {
    const config = loadConfig();
    const db = openDatabase(config.databasePath);
    try {
        const result = await explainRun(createSqliteRepositories(db), process.argv[2]);
        console.log(result.text);
        if (!result.ok) process.exitCode = 1;
    } finally {
        db.close();
    }
}

await main();
