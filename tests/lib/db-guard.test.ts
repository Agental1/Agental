import { describe, expect, it } from "vitest";
import { assertLocalDatabase, nonLocalDatabaseProblems } from "../setup/db-guard";

describe("test database guard", () => {
  const local = "postgres://postgres:postgres@localhost:51234/template1?sslmode=disable";

  it("accepts localhost, 127.0.0.1 and an unset variable", () => {
    expect(nonLocalDatabaseProblems({ DATABASE_URL: local, DIRECT_URL: local })).toEqual([]);
    expect(nonLocalDatabaseProblems({ DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db" })).toEqual([]);
    expect(nonLocalDatabaseProblems({})).toEqual([]);
  });

  it("refuses any other host, an unreadable URL, and a host that only contains the word localhost", () => {
    expect(nonLocalDatabaseProblems({ DATABASE_URL: "postgres://u:p@db.example.com:6543/postgres" })).toHaveLength(1);
    expect(nonLocalDatabaseProblems({ DATABASE_URL: local, DIRECT_URL: "postgres://u:p@aws-0.pooler.example.com:5432/postgres" })).toEqual([
      "DIRECT_URL does not point at localhost or 127.0.0.1",
    ]);
    expect(nonLocalDatabaseProblems({ DATABASE_URL: "not a url" })).toHaveLength(1);
    expect(nonLocalDatabaseProblems({ DATABASE_URL: "postgres://u:p@localhost.example.com/db" })).toHaveLength(1);
    expect(nonLocalDatabaseProblems({ DATABASE_URL: "postgres://localhost@db.example.com/db" })).toHaveLength(1);
  });

  it("throws without repeating the URL (it may hold a password)", () => {
    const url = "postgres://user:s3cret-pass@db.example.com:5432/postgres";
    expect(() => assertLocalDatabase({ DATABASE_URL: url })).toThrow(/Refusing to run tests/);
    try {
      assertLocalDatabase({ DATABASE_URL: url });
    } catch (e) {
      expect(String(e)).not.toContain("s3cret-pass");
      expect(String(e)).not.toContain("db.example.com");
    }
  });

  it("is what this run itself passed", () => {
    expect(() => assertLocalDatabase(process.env)).not.toThrow();
  });
});
