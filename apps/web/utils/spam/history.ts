import prisma from "@/utils/prisma";
import { registeredDomain } from "./signals";
import type { FilterHistory } from "./risk";

// Bound retention to one model and invalidate immediately on a label change.
let cached:
  | { modelId: string; revision: number; history: FilterHistory }
  | undefined;
export async function filterHistory(modelId: string, revision: number) {
  if (cached?.modelId === modelId && cached.revision === revision)
    return cached.history;
  const rows = await prisma.$queryRaw<
    { domain: string; name: string | null; messages: number }[]
  >`
    SELECT lower(split_part("sourceData"->>'ZFROMADDRESS','@',2)) AS domain,
           lower(trim(normalize("sourceData"->>'ZFROMNAME',NFKC))) AS name,
           count(*)::int AS messages
    FROM "SpamHistoricalMessage"
    WHERE "modelId"=${modelId} AND label='good'
      AND "sourceData"->>'ZFROMADDRESS' LIKE '%@%'
    GROUP BY 1,2
  `;
  const history: FilterHistory = {
    domains: new Map(),
    names: new Map(),
    spam: [],
    good: [],
  };
  for (const { domain: host, name, messages } of rows) {
    const domain = registeredDomain(host);
    if (!domain) continue;
    history.domains.set(domain, (history.domains.get(domain) ?? 0) + messages);
    if (!name) continue;
    const previous = history.names.get(name) ?? [];
    previous.push({ domain, messages });
    history.names.set(name, previous);
  }
  const signatures = await prisma.$queryRaw<
    { label: string; signature: string | null }[]
  >`
    SELECT label, jsonb_path_query_first(tokens, '$[*].token ? (@ starts with "^campaign:")') #>> '{}' AS signature
    FROM "SpamTraining" WHERE "modelId"=${modelId}
    ORDER BY "observedAt" DESC LIMIT 2000
  `;
  for (const { label, signature } of signatures) {
    if (signature && (label === "good" || label === "spam"))
      history[label].push(
        new Set(signature.slice("^campaign:".length).split(".")),
      );
  }
  cached = { modelId, revision, history };
  return history;
}
