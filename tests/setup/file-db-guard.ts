import { assertLocalDatabase } from "./db-guard";

// Checked again in each worker, before each test file: an environment changed
// after the global setup still never reaches a remote database.
assertLocalDatabase(process.env);
