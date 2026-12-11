/** Round 13: the largest body an n8n route reads. */
export const MAX_N8N_BODY_BYTES = 64 * 1024;

export type CappedBody = { tooLarge: true } | { tooLarge: false; value: unknown };

/**
 * The JSON body of a request, at most `limit` bytes: a larger one is refused
 * from its Content-Length, or as soon as the stream passes the limit. Anything
 * that is not JSON gives a null value (the schema then answers 400).
 */
export async function readCappedJson(req: Request, limit = MAX_N8N_BODY_BYTES): Promise<CappedBody> {
  if (Number(req.headers.get("content-length") ?? 0) > limit) return { tooLarge: true };
  if (!req.body) return { tooLarge: false, value: null };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        return { tooLarge: true };
      }
      chunks.push(value);
    }
    return { tooLarge: false, value: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch {
    return { tooLarge: false, value: null };
  }
}
