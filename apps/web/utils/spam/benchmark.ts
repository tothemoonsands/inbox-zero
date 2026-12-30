import { assessMail, type FilterHistory } from "./risk";
import { tokenHash } from "./identity";
import { scoreTokens, tokenProbability } from "./scoring";
import type { senderFeatures } from "./sender";

type Example = {
  key: string;
  label: "good" | "spam";
  tokens: Map<string, number>;
  sender?: ReturnType<typeof senderFeatures>;
  phrases?: Set<string>;
  links?: { display: string; target: string }[];
  authenticationFailed?: boolean;
};

export function benchmark(examples: Example[], threshold = 0.9) {
  const groups = new Map<string, Example | null>();
  for (const example of examples) {
    const existing = groups.get(example.key);
    if (existing === undefined) groups.set(example.key, example);
    else if (existing?.label !== example.label) groups.set(example.key, null);
  }
  const unique = [...groups.values()].filter((row) => row !== null);
  const folds = Array.from({ length: 5 }, () => [] as Example[]);
  for (const row of unique) {
    const fold =
      Number.parseInt(tokenHash(row.key).slice(0, 8), 16) % folds.length;
    folds[fold].push(row);
  }
  const baseline = metrics(threshold);
  const current = metrics(threshold);
  const signals: Record<string, number> = {};

  for (const heldOut of folds) {
    const model = { good: 0, spam: 0, bias: 0 };
    const counts = new Map<string, { good: number; spam: number }>();
    const history: FilterHistory = {
      domains: new Map(),
      names: new Map(),
      spam: [],
      good: [],
    };
    for (const training of folds) {
      if (training === heldOut) continue;
      for (const { tokens, label, sender, phrases } of training) {
        if (phrases && phrases.size >= 20) history[label].push(phrases);
        model[label]++;
        for (const token of tokens.keys()) {
          const count = counts.get(token) ?? { good: 0, spam: 0 };
          count[label]++;
          counts.set(token, count);
        }
        if (label === "good" && sender) {
          history.domains.set(
            sender.domain,
            (history.domains.get(sender.domain) ?? 0) + 1,
          );
          const rows = history.names.get(sender.name) ?? [];
          rows.push({ domain: sender.domain, messages: 1 });
          history.names.set(sender.name, rows);
        }
      }
    }
    if (!model.good || !model.spam)
      throw new Error("Insufficient labeled mail for five folds");
    for (const {
      tokens,
      label,
      sender,
      phrases,
      links,
      authenticationFailed,
    } of heldOut) {
      const words = [];
      for (const [token, occurrences] of tokens) {
        const count = counts.get(token);
        if (!count || token === sender?.alignedNameToken) continue;
        words.push({ token, occurrences, ...count });
      }
      baseline.add(
        label,
        scoreTokens(
          words
            .filter(
              (word) =>
                word.token !== sender?.token &&
                word.token !== sender?.domainToken &&
                !word.token.startsWith("^redirect:"),
            )
            .map((word) => ({
              token: word.token,
              occurrences: word.occurrences,
              probability: tokenProbability(word, model),
            })),
        ).score,
      );
      const { score, warnings } = assessMail({
        model,
        words,
        history,
        sender,
        phrases,
        links,
        authenticationFailed,
      });
      current.add(label, score);
      for (const warning of warnings)
        signals[warning] = (signals[warning] ?? 0) + 1;
    }
  }
  return {
    threshold,
    folds: folds.map((fold) => fold.length),
    duplicates: examples.length - groups.size,
    conflicts: groups.size - unique.length,
    baseline: baseline.report(),
    current: current.report(),
    signals,
  };
}

function metrics(threshold: number) {
  let missedSpam = 0,
    caughtSpam = 0,
    falsePositives = 0,
    goodDelivered = 0;
  return {
    add(label: Example["label"], score: number) {
      if (label === "spam") {
        if (score >= threshold) caughtSpam++;
        else missedSpam++;
      } else if (score >= threshold) falsePositives++;
      else goodDelivered++;
    },
    report() {
      return {
        caughtSpam,
        missedSpam,
        falsePositives,
        goodDelivered,
        recall: caughtSpam / (caughtSpam + missedSpam),
        precision:
          caughtSpam + falsePositives
            ? caughtSpam / (caughtSpam + falsePositives)
            : null,
        falsePositiveRate: falsePositives / (falsePositives + goodDelivered),
      };
    },
  };
}
