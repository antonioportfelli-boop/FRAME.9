/**
 * Unicode folding for secret detection.
 *
 * Attackers (or careless callers) can smuggle a secret past a naive ASCII regex
 * by writing `ghp_` with a Cyrillic `р`, a fullwidth `ｇ`, or a zero-width joiner in
 * the middle. `foldWithMap` produces an ASCII-leaning "skeleton" of a string plus an
 * index map back to the original UTF-16 offsets, so a match found in the skeleton
 * can be redacted in the original string without losing surrounding text.
 */

/** Code points removed entirely before matching (invisible / formatting characters). */
export const INVISIBLE_CODE_POINTS = Object.freeze([
  0x00ad, // soft hyphen
  0x034f, // combining grapheme joiner
  0x061c, // arabic letter mark
  0x115f, // hangul choseong filler
  0x1160, // hangul jungseong filler
  0x17b4, // khmer vowel inherent aq
  0x17b5, // khmer vowel inherent aa
  0x180e, // mongolian vowel separator
  0x200b, // zero width space
  0x200c, // zero width non-joiner
  0x200d, // zero width joiner
  0x200e, // left-to-right mark
  0x200f, // right-to-left mark
  0x202a, // left-to-right embedding
  0x202b, // right-to-left embedding
  0x202c, // pop directional formatting
  0x202d, // left-to-right override
  0x202e, // right-to-left override
  0x2060, // word joiner
  0x2061, // function application
  0x2062, // invisible times
  0x2063, // invisible separator
  0x2064, // invisible plus
  0x2066, // left-to-right isolate
  0x2067, // right-to-left isolate
  0x2068, // first strong isolate
  0x2069, // pop directional isolate
  0x3164, // hangul filler
  0xfeff, // zero width no-break space / BOM
  0xffa0, // halfwidth hangul filler
])

const INVISIBLE = new Set(INVISIBLE_CODE_POINTS)

/**
 * Confusable characters folded to their ASCII look-alike. Fullwidth forms and
 * mathematical alphanumerics are handled by NFKC; this table covers scripts that
 * NFKC leaves alone (Cyrillic, Greek, Armenian, Cherokee and a few Latin extensions).
 */
export const HOMOGLYPHS = Object.freeze({
  // Cyrillic lowercase
  'а': 'a', 'в': 'b', 'е': 'e', 'ё': 'e', 'һ': 'h', 'і': 'i', 'ї': 'i', 'ј': 'j', 'к': 'k',
  'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p', 'с': 'c', 'ѕ': 's', 'т': 't', 'у': 'y', 'х': 'x',
  'ԁ': 'd', 'ԛ': 'q', 'ԝ': 'w', 'ӏ': 'l', 'ɡ': 'g', 'ս': 'u', 'ց': 'g', 'օ': 'o', 'ո': 'n',
  // Cyrillic uppercase
  'А': 'A', 'В': 'B', 'Е': 'E', 'Ё': 'E', 'Н': 'H', 'І': 'I', 'Ї': 'I', 'Ј': 'J', 'К': 'K',
  'М': 'M', 'О': 'O', 'Р': 'P', 'С': 'C', 'Ѕ': 'S', 'Т': 'T', 'У': 'Y', 'Х': 'X', 'Ү': 'Y',
  'Ԁ': 'D', 'Ԛ': 'Q', 'Ԝ': 'W', 'Ӏ': 'I',
  // Greek lowercase
  'α': 'a', 'β': 'b', 'γ': 'y', 'ε': 'e', 'ι': 'i', 'κ': 'k', 'ν': 'v', 'ο': 'o', 'ρ': 'p',
  'τ': 't', 'υ': 'u', 'χ': 'x', 'ϲ': 'c', 'ϳ': 'j',
  // Greek uppercase
  'Α': 'A', 'Β': 'B', 'Ε': 'E', 'Ζ': 'Z', 'Η': 'H', 'Ι': 'I', 'Κ': 'K', 'Μ': 'M', 'Ν': 'N',
  'Ο': 'O', 'Ρ': 'P', 'Τ': 'T', 'Υ': 'Y', 'Χ': 'X', 'Ϲ': 'C', 'Ϳ': 'J',
  // Cherokee / Latin extensions that render like ASCII
  'Ꭺ': 'A', 'Ᏼ': 'B', 'Ꮯ': 'C', 'Ꭼ': 'E', 'Ꮋ': 'H', 'Ꮶ': 'K', 'Ꮇ': 'M', 'Ꮲ': 'P', 'Ꮪ': 'S',
  'Ꭲ': 'T', 'Ꮃ': 'W', 'ı': 'i', 'ȷ': 'j', 'ʟ': 'l', 'ɴ': 'n', 'ʀ': 'r', 'ꜱ': 's', 'ᴜ': 'u',
  // Dashes and underscores that look like the separators used in token prefixes
  '‐': '-', '‑': '-', '‒': '-', '–': '-', '—': '-', '−': '-', '⁃': '-', '﹘': '-', '＿': '_',
  '‗': '_', '﹍': '_', '﹎': '_', '﹏': '_',
})

function isDropped(cp) {
  // Invisible formatting characters and combining marks (U+0300–U+036F) are dropped
  // so `g̀hp_` and `g\u200Bhp_` both fold to `ghp_`.
  return INVISIBLE.has(cp) || (cp >= 0x0300 && cp <= 0x036f)
}

function foldCodePoint(ch) {
  if (isDropped(ch.codePointAt(0))) return ''
  // Check the table first: some confusables (e.g. U+2017 DOUBLE LOW LINE) have an
  // NFKC decomposition that would otherwise turn them into a space.
  if (HOMOGLYPHS[ch] !== undefined) return HOMOGLYPHS[ch]
  let mapped = ''
  for (const part of ch.normalize('NFKC')) {
    if (isDropped(part.codePointAt(0))) continue
    mapped += HOMOGLYPHS[part] ?? part
  }
  return mapped
}

/**
 * Fold `input` and return `{ folded, map }` where `map[i]` is the UTF-16 index in
 * `input` of the character that produced `folded[i]`, and `map[folded.length]`
 * is `input.length` (so `[map[s], map[e])` is always a valid original slice).
 */
export function foldWithMap(input) {
  const s = typeof input === 'string' ? input : String(input ?? '')
  let folded = ''
  const map = []
  let i = 0
  for (const ch of s) {
    const f = foldCodePoint(ch)
    for (let k = 0; k < f.length; k++) map.push(i)
    folded += f
    i += ch.length
  }
  map.push(s.length)
  return { folded, map }
}

/** Fold only (no map). */
export function fold(input) {
  return foldWithMap(input).folded
}

/**
 * Map a folded half-open range [start, end) back to the original string.
 * `map[end]` is the original offset of the first folded char AFTER the match, so
 * invisible characters trailing the match are included in the cut.
 */
export function originalRange(map, start, end, originalLength) {
  const from = map[start] ?? originalLength
  const to = end >= map.length - 1 ? originalLength : map[end]
  return [from, Math.max(from, to)]
}

/**
 * Normalize an object key for secret-key matching: fold, lowercase, and drop
 * separators so `X-Api_Key`, `x.api.key` and `ＡＰＩＫＥＹ` compare equal to `xapikey`.
 */
export function compactKey(key) {
  return fold(String(key ?? ''))
    .toLowerCase()
    .replace(/[\s_.\-:/]+/g, '')
}

/** True when the string contains any invisible formatting character. */
export function hasInvisible(input) {
  if (typeof input !== 'string') return false
  for (const ch of input) {
    if (INVISIBLE.has(ch.codePointAt(0))) return true
  }
  return false
}
