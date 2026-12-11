/**
 * Round 13: what a person typed, before it goes to a model provider. Emails,
 * phone numbers, links, full dates (a birth date above all) and the
 * performer's own legal name are replaced by a neutral mark. Pure.
 *
 * Only for text people typed (the question, the conversation). The server's
 * own CONTEXT is a whitelist and is not scrubbed: role and application dates
 * must reach the model. The stage first name stays (docs/ASSISTANT.md).
 */

/** Public on purpose: the only address and host left in place. */
const PUBLIC_EMAIL = "contact@agental.co";
const PUBLIC_LINK = /^(?:https?:\/\/)?(?:www\.)?agental\.co(?:\/[a-z-]{1,30})*\/?$/i;

const EMAIL = /[\p{L}\p{N}.!#$%&'*+/=?^_{|}~-]{1,64}@[\p{L}\p{N}.-]{1,200}\.\p{L}{2,24}/gu;
const EMAIL_SPELLED =
  /[\p{L}\p{N}._+-]{1,64}\s{0,2}(?:[([{]\s?(?:at|arobase)\s?[)\]}]|\s(?:at|arobase)\s)\s{0,2}[\p{L}\p{N}-]{1,64}\s{0,2}(?:[([{]\s?(?:dot|point)\s?[)\]}]|\s(?:dot|point)\s|\.)\s{0,2}\p{L}{2,24}/giu;
const LINK =
  /(?:https?:\/\/|www\.)[^\s<>"']+|(?<![\p{L}\p{N}@.-])(?:[a-z0-9-]{1,63}\.){1,4}(?:com|net|org|co|io|me|tv|app|dev|info|biz|fr|es|it|pt|de|uk|us|ca|eu|be|ch|br|jp|kr|cn|gg|ly|link|site|online|studio|film|actor)(?![\p{L}\p{N}])(?:\/[^\s<>"']*)?/giu;
const HANDLE = /(?<![\p{L}\p{N}@])@[a-z0-9_.]{3,30}/giu;

const MONTHS =
  "january|february|march|april|may|june|july|august|september|october|november|december|" +
  "jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec|" +
  "janvier|f[eé]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[eé]cembre|janv|f[eé]vr|juil|" +
  "enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|" +
  "gennaio|febbraio|aprile|maggio|giugno|luglio|settembre|ottobre|dicembre|" +
  "janeiro|fevereiro|mar[cç]o|maio|junho|julho|setembro|outubro|novembro|dezembro";
const DAY = "\\d{1,2}(?:st|nd|rd|th|er|[ºª°])?";
const YEAR = "(?:(?:19|20)\\d{2}|['’]\\d{2})";
const OF = "(?:(?:of|the|de|del|di|do)\\s{1,2})?";
const L = "(?<![\\p{L}\\p{N}])";
const R = "(?![\\p{L}\\p{N}])";
const FULL_DATES: RegExp[] = [
  // 1995-03-05, 2026/12/01, with a time when there is one
  new RegExp(`${L}(?:19|20)\\d{2}\\s?[-./]\\s?\\d{1,2}\\s?[-./]\\s?\\d{1,2}(?:T[\\d:.]+Z?)?${R}`, "giu"),
  // 03/05/1995, 3.5.95, 3-5-1995
  new RegExp(`${L}\\d{1,2}\\s?[-./]\\s?\\d{1,2}\\s?[-./]\\s?(?:(?:19|20)\\d{2}|\\d{2})${R}`, "giu"),
  // 3 March 1995, 1er mars 1995, 3rd of March, 1995, 3 de marzo de 1995
  new RegExp(`${L}${DAY}[\\s.,-]{0,3}${OF}(?:${MONTHS})\\.?[\\s,-]{0,3}${OF}${YEAR}${R}`, "giu"),
  // March 3, 1995, Mar. 3rd 1995
  new RegExp(`${L}(?:${MONTHS})\\.?[\\s-]{0,3}${OF}${DAY}[\\s,-]{1,3}${OF}${YEAR}${R}`, "giu"),
  // 1995 March 3
  new RegExp(`${L}(?:19|20)\\d{2}[\\s,-]{1,3}(?:${MONTHS})\\.?[\\s-]{1,3}${DAY}${R}`, "giu"),
  // 1995年3月5日, 1995년 3월 5일
  /(?:19|20)\d{2}\s?[年년]\s?\d{1,2}\s?[月월]\s?\d{1,2}\s?[日일]?/gu,
];
/** After a word about birth, a day and a month, or a year alone, is enough. */
const BIRTH = new RegExp(
  `(${L}(?:born|birth\\s?dates?|birthday|date of birth|d\\.?o\\.?b\\.?|n[eé]{1,2}|anniversaire|naissance|nac[ií]|nacid[oa]|nacimiento|cumplea[nñ]os|nat[oa]|nascita|compleanno|nasci|nascid[oa]|nascimento|anivers[aá]rio)${R}[^.!?\\n\\d]{0,30}?)` +
    `(?:${DAY}\\s{0,2}${OF}(?:${MONTHS})(?:\\s{1,2}${OF}\\d{2,4})?|(?:${MONTHS})\\s{1,2}(?:${DAY}(?:,?\\s\\d{2,4})?|\\d{4})|\\d{1,2}[-./]\\d{1,2}|(?:19|20)\\d{2})${R}`,
  "giu"
);
/** Seven digits or more, with the usual separators, on one line. */
const PHONE = /(?<![\p{L}\p{N}])[+(]{0,2}\d(?:[ \t ().\/-]{0,3}\d){6,}/gu;

/** Words never masked as a name: our own vocabulary. */
const NOT_A_NAME = new Set(["agental", "test", "talent", "casting", "the", "de", "da", "del", "von", "van", "la", "le", "el", "di"]);
/** Names that are also everyday words: masked only when written with a capital. */
const ALSO_A_WORD = new Set("will may mark grace hope rose bill art rich page young long king faith joy dawn june april august summer drew chase grant guy pat don rob see sky max for and you not are can how who".split(" "));

const CJK = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u;
const bare = (s: string) => s.normalize("NFD").replace(/\p{M}+/gu, "");
const letters = (s: string) =>
  Array.from(bare(s))
    .map((c) => (/['’]/.test(c) ? "['’]" : c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&") + "\\p{M}*"))
    .join("");

/** Mask the words of these names, whatever the accents. `keep`: the stage first name. */
function maskNames(text: string, names: readonly (string | null | undefined)[], keep?: string | null): string {
  const kept = bare((keep ?? "").trim()).toLowerCase();
  const parts = new Set<string>();
  for (const name of names) {
    for (const word of (name ?? "").normalize("NFKC").trim().slice(0, 200).split(/\s+/)) {
      for (const p of [word, ...word.split(/[-–]/)]) {
        const w = bare(p).replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
        if (w.length < 2 || w.toLowerCase() === kept || NOT_A_NAME.has(w.toLowerCase())) continue;
        parts.add(w);
      }
    }
  }
  if (parts.size === 0) return text;
  let out = text.normalize("NFD");
  // Longest first: "Anne-Marie" before "Anne".
  for (const p of [...parts].sort((a, b) => b.length - a.length)) {
    if (CJK.test(p)) {
      out = out.replace(new RegExp(letters(p), "gu"), "[name]");
      continue;
    }
    const strict = p.length <= 2 || ALSO_A_WORD.has(p.toLowerCase());
    const forms = strict ? [p[0].toUpperCase() + p.slice(1).toLowerCase(), p.toUpperCase()] : [p];
    for (const f of new Set(forms)) {
      out = out.replace(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${letters(f)}(?![\\p{L}\\p{M}\\p{N}])`, strict ? "gu" : "giu"), "[name]");
    }
  }
  return out.normalize("NFC");
}

export interface ScrubNames {
  /** The performer's legal and account names. */
  names?: readonly (string | null | undefined)[];
  /** The stage first name, which the model already has. */
  keep?: string | null;
}

/** Full-width letters and digits become plain ones; invisible characters go. */
function cleaned(text: string): string {
  return text.normalize("NFKC").replace(/[­​-‏‪-‮⁠-⁤﻿]/g, "");
}

export function scrubText(text: string, who: ScrubNames = {}): string {
  let out = cleaned(text)
    .replace(EMAIL, (m) => (m.toLowerCase() === PUBLIC_EMAIL ? m : "[email]"))
    .replace(LINK, (m) => (PUBLIC_LINK.test(m.replace(/[.,;:!?)]+$/, "")) ? m : "[link]"))
    .replace(EMAIL_SPELLED, "[email]")
    .replace(HANDLE, (m, at: number, whole: string) => (whole.slice(at).toLowerCase().startsWith("@agental.co") ? m : "[link]"));
  for (const re of FULL_DATES) out = out.replace(re, "[date]");
  out = out.replace(BIRTH, "$1[date]").replace(PHONE, "[number]");
  return maskNames(out, who.names ?? [], who.keep);
}

/** True when the scrubber would change this text (used to refuse it outright). */
export function hasPersonalData(text: string): boolean {
  return scrubText(text) !== cleaned(text);
}

/** A name someone typed, before a prompt reads it: letters, spaces, hyphens and apostrophes, 40 at most. */
export function safeName(name: string | null | undefined): string {
  return (name ?? "")
    .normalize("NFC")
    .replace(/[’`´]/g, "'")
    .replace(/[^\p{L}\p{M}' -]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
    .trim();
}
