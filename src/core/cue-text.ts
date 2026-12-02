/**
 * Plain text of a caption or subtitle cue, drawn over the enhanced picture.
 *
 * VTT cues are converted by the browser (getCueAsHTML). Other cues fall back to their raw text with WebVTT
 * markup (<i>, <b>, <c.class>, <v Speaker>) removed; any "<" or ">" left by an unclosed or nested tag is
 * removed as well, so no tag can survive, however the text is built. The result is only ever written with
 * textContent, never parsed as HTML.
 */
export function cueText(cue: { text?: string; getCueAsHTML?: () => DocumentFragment }): string {
  const converted = cue.getCueAsHTML?.().textContent;
  if (converted != null) return converted;
  return String(cue.text ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/[<>]/g, "");
}
