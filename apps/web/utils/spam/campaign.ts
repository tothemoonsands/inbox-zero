import { tokenHash } from "./identity";

export function templatePhrases(text: string) {
  const words =
    text
      .slice(0, 100_000)
      .replace(/https?:\/\/\S+/gi, " ")
      .toLowerCase()
      .match(/\p{L}{3,}/gu) ?? [];
  const phrases = new Set<string>();
  for (let i = 0; i < 1500 && i + 3 < words.length; i++)
    phrases.add(tokenHash(words.slice(i, i + 4).join(" ")).slice(0, 16));
  return phrases;
}

export function matchesCampaign(
  phrases: Set<string> | undefined,
  spam: Set<string>[],
  good: Set<string>[],
) {
  if (!phrases || phrases.size < 20 || spam.length < 2) return false;
  const similar = (template: Set<string>) => {
    if (
      template.size < phrases.size * 0.7 ||
      phrases.size < template.size * 0.7
    )
      return false;
    let common = 0;
    for (const phrase of phrases) if (template.has(phrase)) common++;
    return common / (phrases.size + template.size - common) >= 0.7;
  };
  let matches = 0;
  for (const template of spam) {
    if (similar(template) && ++matches === 2) return !good.some(similar);
  }
  return false;
}
