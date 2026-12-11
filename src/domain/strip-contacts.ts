/**
 * Round 13: takes web addresses and email addresses out of text a workflow
 * wrote, before it is stored or shown. The role's own source link (checked
 * against the casting sites) is the only link a performer gets.
 */
const TLD = "com|net|org|info|biz|io|co|app|dev|xyz|site|online|shop|store|link|click|top|club|live|ly|gg|tv|me|ai|cc|ru|uk|fr|de|eu|ca|us|tk|ml|page|website";
const MD_LINK = /\[([^\[\]]{0,300})\]\([^()\s]{0,2000}\)/g;
const SCHEME = /\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s<>"]*/gi;
const PSEUDO = /\b(?:mailto|javascript|data|tel):[^\s<>"]+/gi;
const EMAIL = /[^\s@\uFF20<>()[\]",;:]{1,64}(?:[@\uFF20]|\s?[[(]\s?at\s?[\])]\s?)[^\s@\uFF20<>()[\]",;:]{1,255}/gi;
const WWW = /\bwww\.[^\s<>"]+/gi;
const BARE = new RegExp(`(?<![\\p{L}\\p{N}.-])(?:[\\p{L}\\p{N}-]{1,63}\\.){1,5}(?:${TLD})(?![\\p{L}\\p{N}-])(?:[/?#:][^\\s<>"]*)?`, "giu");

export function stripContacts(value: string): string {
  return value
    .replace(/[\u200B\u2060\uFEFF\u00AD]/g, "")
    .replace(MD_LINK, "$1")
    .replace(SCHEME, "")
    .replace(PSEUDO, "")
    .replace(EMAIL, "")
    .replace(WWW, "")
    .replace(BARE, "")
    .replace(/\(\s*\)|\[\s*\]|<\s*>/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .replace(/[ \t]+$/gm, "")
    .trim();
}
