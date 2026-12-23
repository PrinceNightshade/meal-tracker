// text-key.js — one way to compare food names, shared by search, dedup and the
// blood-sugar learning. Pure, no imports.
//
// textKey("Phở Bò") === textKey("pho bo"), and "ผัดกะเพรา" keeps its letters: every
// alphabet survives. (Stripping to a–z used to turn Thai, Korean, Persian… names into
// "", which made unrelated foods look identical.)
// functions/lib/ai-lookup.js carries its own copy (separate deploy);
// tests/dish-names.test.js checks that the two agree.

// Letters that Unicode doesn't split into base + accent, and Arabic-keyboard
// variants of Persian letters.
const LETTERS = {
  đ: 'd', ð: 'd', ł: 'l', ø: 'o', œ: 'oe', æ: 'ae', ß: 'ss', ı: 'i', þ: 'th',
  ي: 'ی', ى: 'ی', ك: 'ک',
};

/** Lowercase, accents dropped, punctuation and runs of space collapsed to one space. */
export function textKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[đðłøœæßıþيىك]/g, (c) => LETTERS[c])
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // Latin accents only: Thai vowels, Hangul etc. are letters
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim();
}

/** textKey with apostrophes closed up first, so "Joe's" and "joes" match. */
export const matchKey = (text) => textKey(String(text || '').replace(/['’]/g, ''));

// Thai, Chinese, Japanese… are written without spaces between words, so a word
// inside a longer run still counts as a word.
const UNSPACED = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Does `token` start a word of `key` (or sit anywhere in it, for unspaced scripts)? */
export function startsWord(key, token) {
  return ` ${key}`.includes(` ${token}`) || (UNSPACED.test(token) && key.includes(token));
}

/** Enough typed to search? 3 letters, or 2 where a whole dish fits in 2 (김치, 拉麺). */
export function isSearchable(query) {
  const q = String(query || '').trim();
  return q.length >= 3 || (q.length === 2 && UNSPACED.test(q));
}
