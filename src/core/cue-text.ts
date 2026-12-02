/**
 * Plain text of a caption or subtitle cue, drawn over the enhanced picture.
 *
 * VTT cues are converted by the browser (getCueAsHTML). Other cues fall back to their raw text with WebVTT
 * markup (<i>, <b>, <c.class>, <v Speaker>) removed. The fallback reads one character at a time instead of
 * replacing a multi-character pattern: everything from a "<" to the next ">" is dropped, and so is a stray
 * ">", so no "<" or ">" can survive however tags are nested or left unclosed. The result is only ever
 * written with textContent, never parsed as HTML.
 */
export function cueText(cue: { text?: string; getCueAsHTML?: () => DocumentFragment }): string {
  const converted = cue.getCueAsHTML?.().textContent;
  if (converted != null) return converted;
  let text = "",
    inTag = false;
  for (const ch of String(cue.text ?? "")) {
    if (ch === "<") inTag = true;
    else if (ch === ">") inTag = false;
    else if (!inTag) text += ch;
  }
  return text;
}
