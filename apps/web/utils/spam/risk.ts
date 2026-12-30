import { matchesCampaign } from "./campaign";
import {
  scoreContentEvidence,
  scoreMessageTokens,
  type ModelCounts,
  type TokenCounts,
} from "./scoring";
import { senderMismatch, type senderFeatures } from "./sender";
import { lookalike, redirectToken } from "./signals";

export type FilterHistory = {
  domains: Map<string, number>;
  names: Map<string, { domain: string; messages: number }[]>;
  spam: Set<string>[];
  good: Set<string>[];
};

export function assessMail({
  sender,
  links = [],
  authenticationFailed,
  phrases,
  history,
  words,
  model,
}: {
  sender?: ReturnType<typeof senderFeatures>;
  links?: { display: string; target: string }[];
  authenticationFailed?: boolean;
  phrases?: Set<string>;
  history: FilterHistory;
  words: (TokenCounts & { token: string; occurrences: number })[];
  model: ModelCounts;
}) {
  const warnings: string[] = [];
  const good = new Map(
    words.filter((w) => w.good > 0).map((w) => [w.token, w.good]),
  );
  const rescued = sender && good.has(sender.token);
  const unfamiliar =
    sender &&
    !rescued &&
    !history.domains.has(sender.domain) &&
    !good.has(sender.domainToken);
  const mismatch =
    sender &&
    !rescued &&
    senderMismatch(
      sender,
      history.names.get(sender.name) ?? [],
      good.get(sender.alignedNameToken) ?? 0,
    );
  if (mismatch) warnings.push("sender-domain-mismatch");
  const similar =
    sender &&
    !rescued &&
    [sender.domain, ...sender.destinations].some((host) =>
      lookalike(host, history.domains),
    );
  if (similar) warnings.push("lookalike-domain");
  const misleading = links.some(
    ({ display, target }) =>
      !good.has(redirectToken(display, target)) &&
      !history.domains.has(target) &&
      (history.domains.has(display) ||
        display === sender?.domain ||
        lookalike(target, history.domains)),
  );
  if (misleading) warnings.push("link-domain-mismatch");
  if (authenticationFailed) warnings.push("receiver-authentication-failure");
  const clues = words.filter(
    ({ token }) =>
      token !== sender?.alignedNameToken &&
      token !== sender?.domainToken &&
      !token.startsWith("^redirect:"),
  );
  const corroborated = Boolean(
    mismatch || similar || (misleading && (unfamiliar || authenticationFailed)),
  );
  const normal = scoreMessageTokens(clues, model, corroborated);
  let { score, selected } = normal;
  if (unfamiliar) {
    const content = scoreContentEvidence(clues, model);
    if (content.score >= 0.99 && content.score > score) {
      warnings.push("unfamiliar-domain-strong-evidence");
      score = content.score;
      selected = content.selected;
    }
  }
  if (
    authenticationFailed &&
    (mismatch || similar || misleading) &&
    score > 0.5
  )
    score = (2 * score) / (1 + score);
  if (!rescued && matchesCampaign(phrases, history.spam, history.good)) {
    warnings.push("repeated-junk-template");
    score = Math.max(score, 0.99);
  }
  return { score, selected, warnings };
}
