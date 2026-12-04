// Emoji reactions in Gmail's open format: a `text/vnd.google.email-reaction+json` part, {"version":1,"emoji":"👍"},
// with In-Reply-To naming the message reacted to. Anything that doesn't match exactly is treated as ordinary mail.

export const REACTION_TYPE = "text/vnd.google.email-reaction+json";

export function isReactionPart(contentType: string, disposition?: string): boolean {
  return contentType.toLowerCase().split(";")[0].trim() === REACTION_TYPE && disposition?.toLowerCase() !== "attachment";
}

const PICTO = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Presentation}/u;

/** Exactly one emoji (one grapheme cluster, skin tones and ZWJ sequences included). */
export function isSingleEmoji(s: string): boolean {
  if (!s || s.length > 64) return false;
  const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const parts = [...seg.segment(s)];
  return parts.length === 1 && PICTO.test(s);
}

/** The emoji, or null when the part isn't a valid reaction. */
export function parseReaction(json: string): string | null {
  try {
    const v = JSON.parse(json) as { version?: unknown; emoji?: unknown };
    if (v.version !== 1 || typeof v.emoji !== "string") return null;
    return isSingleEmoji(v.emoji) ? v.emoji : null;
  } catch {
    return null;
  }
}
