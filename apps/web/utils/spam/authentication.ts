type Header = { name?: string | null; value?: string | null };

// Only consume the first receiver report in the delivery trace. A message can
// carry additional Authentication-Results supplied by forwards or the sender.
export function providerAuthenticationFailed(
  provider: "google" | "icloud" | "microsoft",
  headers: Header[],
) {
  const receiver = {
    google: /^mx\.google\.com$/i,
    icloud: /^(?:[\w-]+\.)*icloud\.com$/i,
    microsoft: /^(?:[\w-]+\.)*protection\.outlook\.com$/i,
  }[provider];
  let received = false;
  for (const { name, value } of headers.slice(0, 80)) {
    if (!value) continue;
    const key = name?.toLowerCase();
    if (key === "from") return false;
    if (key === "received") {
      const host = /\bby\s+([\w.-]+)(?=\s|;|$)/i.exec(value)?.[1];
      if (host && receiver.test(host)) received = true;
      else if (received) return false;
    }
    if (key !== "authentication-results") continue;
    if (!received || value.length > 8192) return false;
    const results = value
      .toLowerCase()
      .split(";")
      .map((part) => part.trim());
    // Exchange Online can omit the authserv-id on its own ingress report.
    if (receiver.test(results[0])) results.shift();
    else if (provider !== "microsoft" || !results[0].startsWith("spf="))
      return false;
    const verdicts = new Set(results.map((part) => part.split(/\s/u, 1)[0]));
    if (verdicts.has("dmarc=pass")) return false;
    return (
      verdicts.has("dmarc=fail") ||
      (verdicts.has("dkim=fail") &&
        verdicts.has("spf=fail") &&
        !verdicts.has("dkim=pass"))
    );
  }
  return false;
}
