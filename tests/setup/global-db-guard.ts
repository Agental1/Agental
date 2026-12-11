import { assertLocalDatabase } from "./db-guard";

/** Vitest global setup: the whole run stops before any test file when the database is not local. */
export default function setup(): void {
  assertLocalDatabase(process.env);
}
