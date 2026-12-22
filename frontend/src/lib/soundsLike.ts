/**
 * Comparing words by how they sound, for transcripts that spell a word the way
 * the engine heard it: "retox" and "rootik" are both Routiq.
 */
const DEVANAGARI: Record<string, string> = {
  र: 'r', ल: 'l', ळ: 'l', न: 'n', ण: 'n', म: 'n', '\u0902': 'n', '\u0901': 'n',
  ट: 't', ठ: 't', ड: 't', ढ: 't', त: 't', थ: 't', द: 't', ध: 't',
  क: 'k', ख: 'k', ग: 'k', घ: 'k', स: 's', श: 's', ष: 's', ज: 'j', झ: 'j', च: 'j', छ: 'j',
  प: 'p', फ: 'p', ब: 'p', भ: 'p', व: 'p',
}

/** The consonants of a word, with look-alike sounds merged. "routiq" is "rtk". */
export function sound(word: string): string {
  return [...word.toLowerCase()].map(c => DEVANAGARI[c] ?? c).join('')
    .replace(/[^a-z]/g, '')
    .replace(/ch|j/g, 'J').replace(/ph/g, 'p')
    .replace(/x/g, 'ks').replace(/c(?=[eiy])/g, 's')
    .replace(/[cgq]/g, 'k').replace(/d/g, 't').replace(/z/g, 's').replace(/[bfv]/g, 'p').replace(/m/g, 'n')
    .replace(/[aeiouhwy]/g, '')
    .replace(/(.)\1+/g, '$1')
}

/** How many letters must be added, removed, changed or swapped. */
export function distance(a: string, b: string): number {
  let before: number[] = []
  let above = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(above[j] + 1, row[j - 1] + 1, above[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1)
    }
    before = above
    above = row
  }
  return above[b.length]
}

/** The one word or name in the list that was most likely meant, or null when it is not clear. */
export function closest(heard: string, list: readonly string[]): string | null {
  const word = heard.toLowerCase()
  if (list.includes(word)) return word
  if (word.length < 4) return null
  const near = list
    .map(item => ({ item, off: distance(word, item) }))
    .filter(({ item, off }) => item[0] === word[0] && item.length >= 4 && (word.length < 5 ? off <= 1 && sound(word) === sound(item) : off <= 1 || (off <= 2 && word.length >= 7 && sound(word) === sound(item))))
    .sort((a, b) => a.off - b.off)
  // One word in two forms, such as "pothole" and "potholes", is not a doubt.
  const clear = near.every(n => n.off > near[0].off || n.item.startsWith(near[0].item) || near[0].item.startsWith(n.item))
  return near.length && clear ? near[0].item : null
}
