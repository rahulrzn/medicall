const urgentPatterns = [
  /\b(?:emergenc(?:y|ies)|urgent(?:ly)?|ambulance|life threatening|heart attack|cardiac arrest|chest (?:pain|pressure|tightness)|(?:pain|pressure|tightness) in (?:my |the )?chest)\b/,
  /\b(?:(?:can\s*not|cant|can t|can barely|unable to|hard to|struggling to) (?:breathe|breath)|(?:trouble|difficulty|hard time|struggling with|problems?) breath(?:ing)?|short(?:ness)? of breath|not breathing|gasping for air|throat (?:is )?closing|chok(?:e|ed|ing))\b/,
  /\b(?:unconscious|unresponsive|not responding|wont wake up|won t wake up|pass(?:ed|ing)? out|faint(?:ed|ing)?|seizures?|strokes?|slurred speech|sudden weakness)\b/,
  /\b(?:severe (?:pain|allergic reaction|symptoms|injury|headache|burns?)|(?:severe|heavy|uncontrolled) bleed(?:ing)?|bleeding (?:won t stop|wont stop|a lot|heavily|badly|profusely)|(?:won t|wont|can t|cant|cannot) stop bleeding|overdos(?:e|ed|ing)|poison(?:ed|ing)?|anaphylaxis)\b/,
  /\b(?:suicid\w*|self harm|(?:kill|hurt) (?:myself|himself|herself|themselves|yourself)|end my life|want to die)\b/,
];

export function normalizeReceptionistInput(text) {
  return text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function isUrgentIntent(normalized) {
  return urgentPatterns.some((pattern) => pattern.test(normalized));
}
