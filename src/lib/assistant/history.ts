import { INSTRUCTIONS_SCRIPT_ID, mustStayOutOfHistory } from "@/lib/answers/router";

/** One message of the conversation as given to the model. */
export interface HistoryTurn {
  from: "performer" | "team" | "assistant";
  body: string;
}

/** A stored message, oldest first. */
export interface HistoryRow {
  id: string;
  body: string;
  fromTeam: boolean;
  fromAgent: boolean;
  clientKey: string | null;
  answerLevel: number | null;
  answerScriptId: string | null;
}

export const HISTORY_TURNS = 6;

/**
 * Round 13: the recent conversation the model may read. A message answered by
 * the fixed line for instruction-like text, or handed to a person (level 3),
 * stays out with its answer: it would reach the model one message later. The
 * text is checked again for messages stored before answers had a level.
 */
export function historyForModel(rows: readonly HistoryRow[]): HistoryTurn[] {
  const blocked = new Set<string>();
  for (const r of rows) {
    if (r.fromAgent && (r.answerLevel === 3 || r.answerScriptId === INSTRUCTIONS_SCRIPT_ID)) {
      blocked.add(r.id);
      if (r.clientKey?.startsWith("agent-")) blocked.add(r.clientKey.slice("agent-".length));
    }
  }
  // An old answer without a level follows its question out.
  for (const r of rows) if (!r.fromTeam && !r.fromAgent && mustStayOutOfHistory(r.body)) blocked.add(r.id);
  for (const r of rows) if (r.fromAgent && r.clientKey?.startsWith("agent-") && blocked.has(r.clientKey.slice("agent-".length))) blocked.add(r.id);
  return rows
    .filter((r) => !blocked.has(r.id))
    .slice(-HISTORY_TURNS)
    .map((r) => ({ from: r.fromTeam ? "team" : r.fromAgent ? "assistant" : "performer", body: r.body }));
}
