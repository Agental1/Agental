import { ASSISTANT_PAGES } from "./assistant";

/**
 * Round 13, group 2: the answer library (docs/ANSWERS.md). The founder edits
 * the Markdown file; `tools/answers/build.mts` parses it with the functions
 * below into `src/domain/answers.generated.ts`. A test fails when the
 * generated file is stale or an entry uses an unknown token or link.
 */

export const ANSWER_AUDIENCES = ["talent", "casting"] as const;
export type AnswerAudience = (typeof ANSWER_AUDIENCES)[number];

/** Tokens an answer may use. Every figure comes from code, never from the text. */
export const ANSWER_TOKENS = [
  "name",
  "agentName",
  "planName",
  "searchesLeft",
  "searchesLimit",
  "resetDate",
  "commission",
  "profilePercent",
] as const;
export type AnswerToken = (typeof ANSWER_TOKENS)[number];

/**
 * Tokens that need one person's data. A script that uses one is ineligible
 * where there is no person (the n8n email route).
 */
export const PERSONAL_TOKENS: readonly AnswerToken[] = [
  "name",
  "agentName",
  "planName",
  "searchesLeft",
  "searchesLimit",
  "resetDate",
  "profilePercent",
];

/** Locales an entry may carry a translated answer for (`answer.fr:` and so on). */
export const ANSWER_LOCALES = ["fr", "es", "zh", "it", "pt", "ja", "ko"] as const;
export type AnswerLocale = (typeof ANSWER_LOCALES)[number];

export interface AnswerEntry {
  id: string;
  audience: AnswerAudience;
  /** Example questions and key phrases, any language. */
  triggers: string[];
  /** The approved English answer, with tokens. */
  answer: string;
  /** Approved translations, by locale. */
  translations: Partial<Record<AnswerLocale, string>>;
  /** A key of ASSISTANT_PAGES or a public path starting with "/". */
  link: string | null;
  /** A short note on tone for the model and for n8n (for example "formal"). */
  tone: string | null;
}

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PUBLIC_PATH = /^\/[a-z0-9\-/]*$/;
const FIELD = /^([a-z]+(?:\.[a-z]{2})?):\s*(.*)$/;

/** The `{token}` names used in a text. */
export function tokensOf(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
}

/** The path a link resolves to, or null when it is neither a page key nor a public path. */
export function linkPath(link: string | null): string | null {
  if (!link) return null;
  if (link in ASSISTANT_PAGES) return ASSISTANT_PAGES[link as keyof typeof ASSISTANT_PAGES];
  return PUBLIC_PATH.test(link) ? link : null;
}

/**
 * Parse docs/ANSWERS.md. Entries are the `## <id>` headings after the line
 * `# Entries`; each holds one fenced block opened with ```answer. Everything
 * before `# Entries` is documentation and ignored. Returns the entries and a
 * list of readable errors (an entry with an error is left out).
 */
export function parseAnswersMarkdown(md: string): { entries: AnswerEntry[]; errors: string[] } {
  const lines = md.split(/\r?\n/);
  const errors: string[] = [];
  const entries: AnswerEntry[] = [];
  let inEntries = false;
  let fence: string | null = null;
  let current: { id: string; line: number; block: string[] | null; blocks: number } | null = null;

  const finish = () => {
    if (!current) return;
    const at = `entry "${current.id}" (line ${current.line})`;
    if (current.blocks !== 1 || !current.block) {
      errors.push(`${at}: needs exactly one \`\`\`answer block`);
    } else {
      const res = parseBlock(current.id, current.block);
      if (typeof res === "string") errors.push(`${at}: ${res}`);
      else entries.push(res);
    }
    current = null;
  };

  lines.forEach((line, i) => {
    const fenceMatch = /^```(\w*)\s*$/.exec(line);
    if (fenceMatch) {
      if (fence === null) {
        fence = fenceMatch[1] || "plain";
        if (inEntries && current && fence === "answer") {
          current.blocks += 1;
          current.block = [];
        }
      } else {
        fence = null;
      }
      return;
    }
    if (fence !== null) {
      if (fence === "answer" && current?.block) current.block.push(line);
      return;
    }
    if (/^# Entries\s*$/.test(line)) {
      inEntries = true;
      return;
    }
    if (!inEntries) return;
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      finish();
      current = { id: h[1], line: i + 1, block: null, blocks: 0 };
    }
  });
  finish();
  if (!inEntries) errors.push('missing the "# Entries" line');

  const seen = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.id)) errors.push(`entry "${e.id}": id used twice`);
    seen.add(e.id);
  }
  return { entries, errors };
}

function parseBlock(id: string, block: string[]): AnswerEntry | string {
  if (!ID.test(id)) return "the id must be lowercase words joined by hyphens";
  const fields = new Map<string, string>();
  const triggers: string[] = [];
  let last: string | null = null;
  for (const raw of block) {
    if (!raw.trim()) continue;
    const bullet = /^\s*-\s+(.+)$/.exec(raw);
    if (bullet && last === "triggers") {
      triggers.push(bullet[1].trim());
      continue;
    }
    const f = FIELD.exec(raw);
    if (f && !/^\s/.test(raw)) {
      if (fields.has(f[1])) return `field "${f[1]}" given twice`;
      fields.set(f[1], f[2].trim());
      last = f[1];
      continue;
    }
    // An indented line continues the previous text field.
    if (/^\s+\S/.test(raw) && last && last !== "triggers" && fields.has(last)) {
      fields.set(last, `${fields.get(last)} ${raw.trim()}`.trim());
      continue;
    }
    return `cannot read the line "${raw.trim().slice(0, 60)}"`;
  }
  const audience = fields.get("audience");
  if (!audience || !(ANSWER_AUDIENCES as readonly string[]).includes(audience)) return "audience must be talent or casting";
  const answer = fields.get("answer") ?? "";
  if (!answer) return "answer is empty";
  if (triggers.length === 0) return "triggers needs at least one bullet";
  const translations: Partial<Record<AnswerLocale, string>> = {};
  for (const [k, v] of fields) {
    if (k.startsWith("answer.")) {
      const loc = k.slice(7);
      if (!(ANSWER_LOCALES as readonly string[]).includes(loc)) return `unknown locale in "${k}"`;
      if (v) translations[loc as AnswerLocale] = v;
    } else if (!["audience", "triggers", "answer", "link", "tone"].includes(k)) {
      return `unknown field "${k}"`;
    }
  }
  return {
    id,
    audience: audience as AnswerAudience,
    triggers,
    answer,
    translations,
    link: fields.get("link") || null,
    tone: fields.get("tone") || null,
  };
}

/** Problems that make an entry unsafe to serve: unknown tokens, bad links, banned text. */
export function validateEntries(entries: AnswerEntry[]): string[] {
  const problems: string[] = [];
  for (const e of entries) {
    const texts = [e.answer, ...Object.values(e.translations)];
    for (const text of texts) {
      for (const t of tokensOf(text)) {
        if (!(ANSWER_TOKENS as readonly string[]).includes(t)) problems.push(`${e.id}: unknown token {${t}}`);
      }
      if (/—/.test(text)) problems.push(`${e.id}: em dash in the answer`);
      // Figures come from tokens: a percent or a dollar amount in the text is refused.
      if (/\d\s?%|\$\s?\d|\d\s?\$/.test(text)) problems.push(`${e.id}: a figure is written in the text, use a token`);
    }
    for (const [loc, text] of Object.entries(e.translations)) {
      const a = new Set(tokensOf(e.answer));
      const b = new Set(tokensOf(text));
      if (a.size !== b.size || [...a].some((t) => !b.has(t))) problems.push(`${e.id}: answer.${loc} uses other tokens than answer`);
    }
    if (e.link && !linkPath(e.link)) problems.push(`${e.id}: unknown link "${e.link}"`);
  }
  return problems;
}

/** The TypeScript module written to src/domain/answers.generated.ts. */
export function renderAnswersModule(entries: AnswerEntry[]): string {
  return (
    "// Generated by tools/answers/build.mts from docs/ANSWERS.md. Do not edit by hand:\n" +
    "// edit docs/ANSWERS.md, then run `pnpm exec tsx tools/answers/build.mts`.\n" +
    'import type { AnswerEntry } from "./answers-format";\n\n' +
    `export const FILE_SCRIPTS: readonly AnswerEntry[] = ${JSON.stringify(entries, null, 2)};\n`
  );
}
