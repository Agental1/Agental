/**
 * Round 13, group 2: build the answer library.
 *
 *   pnpm exec tsx tools/answers/build.mts           write src/domain/answers.generated.ts
 *   pnpm exec tsx tools/answers/build.mts --check   exit 1 when the file is stale or invalid
 *
 * Reads docs/ANSWERS.md (the founder edits it). Refuses to write when an entry
 * cannot be read or uses an unknown token or link.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseAnswersMarkdown, renderAnswersModule, validateEntries } from "../../src/domain/answers-format";

const ROOT = new URL("../..", import.meta.url).pathname;
const SOURCE = join(ROOT, "docs/ANSWERS.md");
const TARGET = join(ROOT, "src/domain/answers.generated.ts");

const { entries, errors } = parseAnswersMarkdown(await readFile(SOURCE, "utf8"));
const problems = [...errors, ...validateEntries(entries)];
if (problems.length) {
  console.error(`docs/ANSWERS.md has ${problems.length} problem(s):\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
const out = renderAnswersModule(entries);
if (process.argv.includes("--check")) {
  const current = await readFile(TARGET, "utf8").catch(() => "");
  if (current !== out) {
    console.error("src/domain/answers.generated.ts is stale: run pnpm exec tsx tools/answers/build.mts");
    process.exit(1);
  }
  console.log(`answers: ${entries.length} entries, up to date`);
} else {
  await writeFile(TARGET, out);
  console.log(`answers: wrote ${entries.length} entries to src/domain/answers.generated.ts`);
}
