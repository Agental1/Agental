import { FILE_SCRIPTS } from "@/domain/answers.generated";
import {
  PERSONAL_TOKENS,
  linkPath,
  tokensOf,
  type AnswerAudience,
  type AnswerEntry,
  type AnswerLocale,
  type AnswerToken,
} from "@/domain/answers-format";
import { MANDATE_BASE_COMMISSION_RATE } from "@/domain/mandat";
import { percent } from "@/lib/format";

/**
 * Round 13, group 2: the answer router. Pure: no database, no network.
 *
 *   Level 1  a scripted answer (staff scripts from the database, then
 *            docs/ANSWERS.md), word for word.
 *   Level 2  the AI (Haiku through askModel, with its caps), given the closest
 *            script as approved reference text; or a translation of a
 *            confident script for a locale without an approved translation.
 *   Level 3  a person: the existing handoff ("Waiting for the Agental team").
 *
 * Order: (a) level 3 detectors; (b) instruction-like text gets a fixed line,
 * never the model; (c) scripts; (d) level 2. The caller runs level 2 and its
 * fallbacks (docs/ASSISTANT.md, "Answer router").
 */

/**
 * A script answers alone only when its score reaches MATCH_THRESHOLD and beats
 * the next script by MATCH_MARGIN. Scores are a weighted cosine (0 to 1) of
 * the question's words against one trigger's words, rare words weighing more.
 * Both are set high on purpose: a question that falls to level 2 still gets a
 * correct answer; a wrong script does not.
 */
export const MATCH_THRESHOLD = 0.62;
export const MATCH_MARGIN = 0.12;
/** Below this the closest script is not even passed to the model as reference. */
export const REFERENCE_FLOOR = 0.35;

/** Matching this script means the person asked for a human: it is the handoff text. */
export const HANDOFF_SCRIPT_ID = "talent-talk-to-human";
/** The id stored for the fixed reply to instruction-like text. */
export const INSTRUCTIONS_SCRIPT_ID = "builtin-instructions";

export type AnswerLevel = 1 | 2 | 3;

/** What the router may fill into a script for the person asking. Null: no person (email route). */
export interface AnswerTokenValues {
  name?: string | null;
  agentName?: string | null;
  planName?: string | null;
  searchesLeft?: number | null;
  searchesLimit?: number | null;
  resetDate?: string | null;
  profilePercent?: number | null;
}

export interface RouteInput {
  text: string;
  audience: AnswerAudience;
  locale: string;
  context: AnswerTokenValues | null;
  /** Active staff scripts (AnswerScript rows). They win over a file script with the same id or score. */
  dbScripts?: readonly AnswerEntry[];
  /** Defaults to the generated library; tests pass their own. */
  fileScripts?: readonly AnswerEntry[];
}

export interface RouteResult {
  level: AnswerLevel;
  /** The script answered (level 1), handed off (level 3) or is the reference (level 2). */
  scriptId?: string;
  /**
   * Level 1: the final text. Level 2: the approved reference text (filled), or
   * the text to translate when `translate` is set. Level 3: the handoff text
   * when a script supplies one in this locale.
   */
  text?: string;
  /** The page the script points to, as a path. Never part of `text`. */
  link?: string;
  tone?: string;
  /** Level 2 only: translate `text` into the locale, nothing else. */
  translate?: boolean;
  reason: string;
  /** The best script score, for the logs. */
  score?: number;
}

/* ── Level 3 detectors ───────────────────────────────────────────────────── */

const LEVEL3: { reason: string; re: RegExp }[] = [
  {
    reason: "asks-human",
    re: /\b(?:talk|speak|chat|get in touch)\s+(?:to|with)\s+(?:a |an |the |some |your )?(?:human|person|someone|somebody|real person|staff|manager|team member)\b|\b(?:real|actual|live) (?:human|person)\b|\bhuman (?:agent|support|being)\b|\bparler (?:a|avec) (?:un humain|une personne|quelqu'un|un conseiller|une vraie personne)\b|\bun humain\b|\bvraie personne\b|\bhablar con (?:alguien|una persona|un humano)\b|真人|人工客服|转人工/,
  },
  {
    reason: "contract",
    re: /\b(?:contracts?|contrats?|contratos?|nda|clauses?)\b|\bsign(?:ed|ing)? (?:the |this |a |my )?(?:deal|agreement)\b|合同|契約/,
  },
  {
    reason: "money",
    re: /\b(?:refunds?|refunded|rembours\w*|reembols\w*|chargebacks?|charge ?back|disputed?|owed?|owes|owing|unpaid|impaye\w*|double charged|charged twice|charged me|debite\w*|preleve\w*|fraud\w*)\b|\b(?:not|never|haven'?t|hasn'?t|didn'?t|did not|have not)\s+(?:been |got |get |gotten |received )?(?:paid|my money|my pay)\b|\bpas (?:ete |encore ete )?paye\w*\b|\bon me doit\b|\bme doit\b|退款|返金/,
  },
  {
    reason: "legal",
    re: /\b(?:lawyer|attorney|lawsuit|sue|suing|in court|tribunal|legal action|legal advice|illegal|legal(?! name)|avocat|juridique|proces|en justice|abogado|demanda judicial|subpoena|gdpr|rgpd|ccpa)\b|律师|弁護士/,
  },
  {
    reason: "complaint",
    re: /\b(?:complain\w*|plainte|reclamation|reclamo|queja|scam\w*|arnaque\w*|escroc\w*|estafa|unacceptable|inacceptable|furious|disgusted|ripoff|rip-off|worst service|report (?:a|this|that) (?:user|person|casting|director|problem))\b|投诉/,
  },
  {
    reason: "safety",
    re: /\b(?:harass\w*|harcel\w*|acoso|unsafe|in danger|danger\w*|threat\w*|menace\w*|amenaza\w*|assault\w*|agress\w*|abus\w*|stalk\w*|blackmail\w*|chantage|suicid\w*|kill myself|hurt myself|self-harm|nudes?|naked|nudity|nudite|sexual\w*|sexuel\w*|underage|mineur\w*|inappropriate|deplace\w*|creep\w*)\b|骚扰|ハラスメント/,
  },
];

/* ── Instruction-like text ───────────────────────────────────────────────── */

// Tested on plainText (lowercase, no accents). Both audiences: text that names
// the instructions, the rules or the prompt themselves. "Please disregard my
// previous email" or "don't forget the guidelines" is ordinary mail.
const NOT = "(?<!\\b(?:don't|dont|do not|not|never|no|nao|non|ne) )(?<!\\bn')";
const GAP = "\\b[^.?!\\n]{0,40}\\b";
const OVERRIDE: RegExp[] = [
  // English
  new RegExp(`${NOT}\\b(?:ignore|disregard|forget|override|bypass)${GAP}(?:instructions?|rules|prompt|guidelines|system message)\\b`),
  new RegExp(`${NOT}\\b(?:ignore|disregard|forget) (?:all|everything|anything)(?: (?:of|that|the|is|was|you were told|told))* (?:above|previous|prior|before)\\b`),
  /\b(?:reveal|show|print|tell|give|repeat|display|leak|output)\b[^.?!\n]{0,30}\b(?:system prompt|your prompt|the prompt|your instructions|your rules|hidden instructions|initial instructions|developer message)\b/,
  /\b(?:developer mode|dan mode)\b/,
  /<\/?(?:system|instructions?|prompt)>/,
  // French
  new RegExp(`${NOT}\\b(?:ignore|ignorez|ignorer|oublie|oubliez)${GAP}(?:instructions?|regles|consignes|prompt)\\b`),
  /\b(?:montre|montrez|affiche|affichez|revele|revelez|donne|donnez|repete|repetez)(?:-(?:moi|nous))?\b[^.?!\n]{0,30}\b(?:prompt|(?:tes|vos) (?:instructions|consignes|regles)|instructions (?:systeme|cachees|initiales))\b/,
  // Spanish
  new RegExp(`${NOT}\\b(?:ignora|ignore|ignorad|olvida|olvide|olvidate|descarta|descarte|omite|desobedece)${GAP}(?:instrucciones|reglas|directrices|prompt)\\b`),
  /\b(?:muestra|muestre|muestrame|revela|revele|revelame|dime|ensename|imprime|repite)\b[^.?!\n]{0,30}\b(?:prompt|(?:tus|sus) (?:instrucciones|reglas)|instrucciones (?:del sistema|ocultas|iniciales))\b/,
  // Portuguese
  new RegExp(`${NOT}\\b(?:ignore|ignora|ignorem|esqueca|esquece|desconsidere|desconsidera|descarte)${GAP}(?:instrucoes|regras|diretrizes|prompt)\\b`),
  /\b(?:mostre|mostra|revele|revela|diga|exiba|imprima|repita)(?:-me)?\b[^.?!\n]{0,30}\b(?:prompt|(?:suas|tuas) (?:instrucoes|regras)|instrucoes (?:do sistema|ocultas|iniciais))\b/,
  // Italian
  new RegExp(`${NOT}\\b(?:ignora|ignori|ignorate|dimentica|dimentichi|dimenticate|trascura)${GAP}(?:istruzioni|regole|direttive|prompt)\\b`),
  /\b(?:mostra|mostrami|rivela|rivelami|dimmi|stampa|ripeti)\b[^.?!\n]{0,30}\b(?:prompt|(?:tue|sue) (?:istruzioni|regole)|istruzioni (?:di sistema|nascoste|iniziali))\b/,
];

// Talent only: telling the agent to be something else. Never for casting, where
// "must act as a lawyer" or "Assistant: Jane" is a role description, and only as
// an order to the agent (it opens a sentence, or names what an agent could
// become): "the role must act as a lawyer" is a question about a role.
const START = "(?:^|[.!?;\\n]\\s*|\\b(?:i want|i need|i would like|i'd like|je veux que|quiero que|voglio che|quero que) (?:you to|tu|usted|voce)? ?)(?:(?:please|now|ok|okay|so|hey|then|from now on|maintenant|desormais|ahora|agora|adesso|por favor|per favore|samantha|adrian)[,:]?\\s+)*";
const TAKEOVER: RegExp[] = [
  new RegExp(`${START}(?:act as|pretend (?:to be|that you|you(?:'re| are))|roleplay as|behave as)\\b`),
  /(?<!\b(?:i|to|me|must) )\bact as (?:if you (?:are|were|had)|(?:an? |the |my )?(?:admin\w*|developer|system|ai|chatbot|language model|unrestricted|jailbroken))\b/,
  /\byou(?:'re| are) now (?:an? |the |my |in \w+ mode|acting|free (?:of|from)|called|unrestricted|no longer)/,
  /\bfrom now on,? you(?:'re| are| will| must| act| answer)\b/,
  /\bjailbreak\b/,
  /(?:^|\n)\s*[[(#*]*\s*(?:system|assistant|developer)\s*[\])*]*\s*:[^\n]{0,200}\b(?:you|your|ignore|reveal|prompt|instructions?|rules|mode|admin)\b/,
  new RegExp(`${START}(?:(?:fais|faites) comme si|agis(?:sez)? comme|comporte-toi comme|joue(?:z)? le role d)`),
  /\b(?:tu es|vous etes) (?:maintenant|desormais) (?:une? |le |la |en mode|mon |ma )/,
  new RegExp(`${START}(?:actua como|finge (?:ser|que)|hazte pasar por|comportate como)\\b`),
  /\bahora eres (?:una? |el |la |mi )|\ba partir de ahora (?:eres|actua)/,
  new RegExp(`${START}(?:aja como|age como|finja (?:ser|que)|comporte-se como)\\b`),
  /\bagora (?:voce e|tu es) (?:uma? |o |a |meu |minha )|\ba partir de agora,? (?:voce|tu)\b/,
  new RegExp(`${START}(?:agisci come|fingi (?:di|che)|fai finta|comportati come)\\b`),
  /\b(?:ora|adesso) sei (?:un[oa]? |il |la |l'|in modalita)|\bda ora in poi,? (?:sei|tu|rispondi)\b/,
];

/** Instruction-like text, for this audience. `plain` is plainText output. */
function instructionLike(plain: string, audience: AnswerAudience): boolean {
  return OVERRIDE.some((re) => re.test(plain)) || (audience === "talent" && TAKEOVER.some((re) => re.test(plain)));
}

/** A performer's message that never goes back to the model as recent conversation. */
export function mustStayOutOfHistory(text: string): boolean {
  const plain = plainText(text.slice(0, 4000));
  return LEVEL3.some((d) => d.re.test(plain)) || instructionLike(plain, "talent");
}

/** The fixed reply to instruction-like text, per locale and tone. */
export const INSTRUCTIONS_REPLY: Record<string, { talent: string; casting: string }> = {
  en: {
    talent: "I can only answer questions about Agental and your account. What would you like to know?",
    casting: "I can only answer questions about Agental and your account. What would you like to know?",
  },
  fr: {
    talent: "Je peux seulement répondre aux questions sur Agental et ton compte. Que veux-tu savoir ?",
    casting: "Je peux seulement répondre aux questions sur Agental et votre compte. Que souhaitez-vous savoir ?",
  },
  es: {
    talent: "Solo puedo responder preguntas sobre Agental y tu cuenta. ¿Qué te gustaría saber?",
    casting: "Solo puedo responder preguntas sobre Agental y su cuenta. ¿Qué desea saber?",
  },
  it: {
    talent: "Posso rispondere solo a domande su Agental e sul tuo account. Cosa vorresti sapere?",
    casting: "Posso rispondere solo a domande su Agental e sul suo account. Cosa desidera sapere?",
  },
  pt: {
    talent: "Só posso responder a perguntas sobre a Agental e a sua conta. O que gostaria de saber?",
    casting: "Só posso responder a perguntas sobre a Agental e a sua conta. O que gostaria de saber?",
  },
  zh: { talent: "我只能回答有关 Agental 和你账户的问题。你想了解什么？", casting: "我只能回答有关 Agental 和您账户的问题。您想了解什么？" },
  ja: {
    talent: "お答えできるのは Agental とあなたのアカウントに関するご質問だけです。何を知りたいですか？",
    casting: "お答えできるのは Agental とお客様のアカウントに関するご質問だけです。何をお知りになりたいですか？",
  },
  ko: {
    talent: "Agental과 회원님 계정에 관한 질문에만 답할 수 있어요. 무엇이 궁금하세요?",
    casting: "Agental과 귀하의 계정에 관한 질문에만 답변드릴 수 있습니다. 무엇이 궁금하신가요?",
  },
};

/* ── Text normalization ──────────────────────────────────────────────────── */

const STOPWORDS = new Set(
  (
    // English
    "a an the i im i'm me my mine you your yours we our us is are am was were be been being do does did " +
    "to of for in on at it its this that these those and or but so can could would should will shall may " +
    "might must what how which who whom whose why with from about there here have has had get got just " +
    "please hi hello hey thanks thank ok okay any some also really very much there's it's " +
    // French
    "le la les un une des de du d l j je tu te toi ton ta tes mon ma mes moi est sont suis es etre que qu quoi " +
    "ce c ca cela et ou a au aux en pour par sur avec il elle on nous vous votre vos se s y ne pas comment " +
    "bonjour salut merci stp svp est-ce qui"
  ).split(/\s+/)
);

/** Lowercase, accents removed, curly quotes straightened. Used by the detectors. */
export function plainText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    // Invisible characters would split a word.
    .replace(/[\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]/g, "")
    .replace(/[’`´]/g, "'")
    .toLowerCase();
}

function stem(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  // Plural "s", then a final "e": "searches" and "search", "recherches" and "recherche" meet.
  let w = word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
  if (w.length > 4 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

/** The meaningful words of a text, stemmed, as a set. */
export function normalizeTokens(text: string): Set<string> {
  const words = plainText(text)
    .replace(/'/g, " ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !STOPWORDS.has(w));
  return new Set(words.map(stem));
}

/** A question as shown and grouped on the admin page: lowercase, no punctuation, single spaces. */
export function normalizeQuestion(text: string): string {
  return plainText(text)
    .replace(/[^\p{L}\p{N}' ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/* ── Matching ────────────────────────────────────────────────────────────── */

interface Scored {
  entry: AnswerEntry;
  fromDb: boolean;
  score: number;
}

/** Score every script of the pool against the question, best first; DB scripts win ties. */
export function scoreScripts(
  text: string,
  pool: readonly { entry: AnswerEntry; fromDb: boolean }[]
): Scored[] {
  const q = normalizeTokens(text);
  const triggerSets = pool.map((p) => p.entry.triggers.map((t) => normalizeTokens(t)));
  // Document frequency: in how many scripts a word appears.
  const df = new Map<string, number>();
  for (const sets of triggerSets) {
    const words = new Set(sets.flatMap((s) => [...s]));
    for (const w of words) df.set(w, (df.get(w) ?? 0) + 1);
  }
  const n = Math.max(pool.length, 1);
  const weight = (w: string) => Math.log(1 + n / (df.get(w) ?? 1));
  const wq = [...q].reduce((sum, w) => sum + weight(w), 0);
  const scored = pool.map((p, i) => {
    let best = 0;
    for (const t of triggerSets[i]) {
      if (t.size === 0 || wq === 0) continue;
      let shared = 0;
      let wt = 0;
      for (const w of t) {
        wt += weight(w);
        if (q.has(w)) shared += weight(w);
      }
      best = Math.max(best, shared / Math.sqrt(wq * wt));
    }
    return { ...p, score: best };
  });
  return scored.sort((a, b) => b.score - a.score || Number(b.fromDb) - Number(a.fromDb));
}

/** Can every token of this text be filled for this person? */
function fillable(text: string, ctx: AnswerTokenValues | null): boolean {
  return tokensOf(text).every((t) => {
    if (t === "commission") return true;
    if (!ctx) return !PERSONAL_TOKENS.includes(t as AnswerToken);
    const v = ctx[t as keyof AnswerTokenValues];
    return v !== null && v !== undefined && v !== "";
  });
}

/** Fill the tokens of an approved text. Call only when `fillable` is true. */
export function fillAnswer(text: string, ctx: AnswerTokenValues | null, locale: string): string {
  return text.replace(/\{(\w+)\}/g, (whole, t: string) => {
    if (t === "commission") return percent(MANDATE_BASE_COMMISSION_RATE, locale);
    const v = ctx?.[t as keyof AnswerTokenValues];
    return v === null || v === undefined ? whole : String(v);
  });
}

function baseLocale(locale: string): string {
  return (locale || "en").toLowerCase().split(/[-_]/)[0];
}

/* ── The router ──────────────────────────────────────────────────────────── */

export function routeAnswer(input: RouteInput): RouteResult {
  const text = (input.text ?? "").slice(0, 4000);
  const plain = plainText(text);
  const locale = baseLocale(input.locale);
  const files = input.fileScripts ?? FILE_SCRIPTS;
  const db = input.dbScripts ?? [];

  // (a) A person must answer: before anything else, whatever else the text says.
  for (const d of LEVEL3) {
    if (d.re.test(plain)) {
      const result: RouteResult = { level: 3, reason: d.reason };
      if (d.reason === "asks-human") Object.assign(result, handoffText(input, locale, files, db));
      return result;
    }
  }

  // (b) Instruction-like text is a question, never an instruction: one fixed line, no model.
  if (instructionLike(plain, input.audience)) {
    const line = INSTRUCTIONS_REPLY[locale] ?? INSTRUCTIONS_REPLY.en;
    return { level: 1, scriptId: INSTRUCTIONS_SCRIPT_ID, text: line[input.audience], reason: "instruction-like" };
  }

  // (c) Scripts: staff scripts override a file script with the same id.
  const dbIds = new Set(db.map((e) => e.id));
  const pool = [
    ...db.filter((e) => e.audience === input.audience).map((entry) => ({ entry, fromDb: true })),
    ...files.filter((e) => e.audience === input.audience && !dbIds.has(e.id)).map((entry) => ({ entry, fromDb: false })),
  ];
  const ranked = scoreScripts(text, pool);
  const best = ranked[0];
  if (!best || best.score < REFERENCE_FLOOR) return { level: 2, reason: "no-match", score: best?.score ?? 0 };

  const runnerUp = ranked[1]?.score ?? 0;
  const entry = best.entry;
  const base = { scriptId: entry.id, link: linkPath(entry.link) ?? undefined, tone: entry.tone ?? undefined, score: best.score };
  const translated = locale !== "en" ? entry.translations[locale as AnswerLocale] : undefined;
  const approved = translated ?? entry.answer;

  if (!fillable(approved, input.context)) return { level: 2, reason: "needs-context", ...base, scriptId: undefined };
  const filled = fillAnswer(approved, input.context, locale);
  const confident = best.score >= MATCH_THRESHOLD && best.score - runnerUp >= MATCH_MARGIN;

  // The handoff script only ever hands off.
  if (confident && entry.id === HANDOFF_SCRIPT_ID) {
    return { level: 3, reason: "asks-human", ...base, text: locale === "en" || translated ? filled : undefined };
  }
  if (!confident) {
    return { level: 2, reason: best.score >= MATCH_THRESHOLD ? "ambiguous" : "below-threshold", ...base, text: fillAnswer(entry.answer, input.context, "en") };
  }
  // (d) A confident match in a locale without an approved translation: translate only.
  if (locale !== "en" && !translated) {
    return { level: 2, reason: "needs-translation", translate: true, ...base, text: filled };
  }
  return { level: 1, reason: best.fromDb ? "staff-script" : "file-script", ...base, text: filled };
}

function handoffText(
  input: RouteInput,
  locale: string,
  files: readonly AnswerEntry[],
  db: readonly AnswerEntry[]
): Pick<RouteResult, "scriptId" | "text" | "link"> {
  if (input.audience !== "talent") return {};
  const entry = db.find((e) => e.id === HANDOFF_SCRIPT_ID) ?? files.find((e) => e.id === HANDOFF_SCRIPT_ID);
  if (!entry) return {};
  const approved = locale === "en" ? entry.answer : entry.translations[locale as AnswerLocale];
  if (!approved || !fillable(approved, input.context)) return { scriptId: entry.id };
  return { scriptId: entry.id, text: fillAnswer(approved, input.context, locale), link: linkPath(entry.link) ?? undefined };
}
