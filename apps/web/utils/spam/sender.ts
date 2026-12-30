import { registeredDomain } from "./signals";
import { extractEmailAddresses, extractNameFromEmail } from "@/utils/email";
import type { ParsedMessage } from "@/utils/types";
import { tokenHash } from "./identity";

export function senderFeatures(headers: ParsedMessage["headers"]) {
  const from = headers.from;
  const replyTo = headers["reply-to"] ?? "";
  if (
    !from ||
    from.length > 1500 ||
    replyTo.length > 1500 ||
    !from.includes("<")
  )
    return;
  const name = extractNameFromEmail(from)
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .trim()
    .toLowerCase();
  const [domain, extra] = domains(from);
  if (!name || !domain || extra) return;
  const destinations = [
    ...new Set(domains(replyTo).filter((host) => host !== domain)),
  ].sort();

  // Keep the full display name out of the training ledger and decision evidence.
  const token = `^sender:${tokenHash(JSON.stringify([name, domain, destinations]))}`;
  return {
    name,
    domain,
    destinations,
    token,
    domainToken: `^domain:${tokenHash(domain)}`,
    alignedNameToken: `^aligned-name:${tokenHash(name)}`,
    aligned: matchesName(name, domain),
  };
}

export function senderMismatch(
  sender: NonNullable<ReturnType<typeof senderFeatures>>,
  history: { domain: string; messages: number }[],
  alignedCorrections: number,
) {
  const known = new Map<string, number>();
  for (const row of history) {
    const domain = registeredDomain(row.domain);
    if (domain) known.set(domain, (known.get(domain) ?? 0) + row.messages);
  }
  // A personal name or a shared display name alone doesn't establish a brand.
  const established =
    alignedCorrections >= 3 ||
    [...known].some(
      ([domain, count]) => count >= 3 && matchesName(sender.name, domain),
    );
  if (!established) return false;
  return (
    !known.has(sender.domain) ||
    sender.destinations.some((domain) => !known.has(domain))
  );
}

function matchesName(name: string, domain: string) {
  const compact = name.replace(/[\s.-]/gu, "");
  return (
    compact.length >= 3 && compact === domain.split(".")[0].replaceAll("-", "")
  );
}

function domains(header: string) {
  return extractEmailAddresses(header)
    .map((address) =>
      registeredDomain(address.slice(address.lastIndexOf("@") + 1)),
    )
    .filter((domain) => domain !== null);
}
