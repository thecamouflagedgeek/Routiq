/**
 * Finding "Hey Routiq" in a transcript. Speech engines do not know the name,
 * so the spellings they write for it are accepted, but only after a greeting.
 */
const NAME = [
  'rout(?:iq|ique|ik|ic|ick|eek)', 'root(?:iq|ique|ik|ic|ick|eek)', 'r(?:u|oo|ou)t(?:i|ee)(?:k|q|c)', 'ro(?:ute|ot)\\s?(?:iq|ik|ick|teak|eek)',
  '(?:h?r(?:i|ee)th?ik)', 'rotik', 'routine', 'routing', 'boutique', 'critique', 'रूटीक', 'रुटीक', 'रूटिक', 'रुटिक',
].join('|')
const WAKE = new RegExp(`(?:^|[\\s,.!?])(?:hey|hay|hi|hello|ok|okay|हे|हाय|ओके)[\\s,]+(?:${NAME})(?=$|[\\s,.!?।])`, 'i')

/** What was said after the wake phrase ("" when nothing), or null without it. */
export function afterWakePhrase(text: string): string | null {
  const match = WAKE.exec(text)
  if (!match) return null
  return text.slice(match.index + match[0].length).replace(/^[\s,.!?।]+/, '').trim()
}
