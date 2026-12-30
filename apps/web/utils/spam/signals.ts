import { domainToUnicode } from "node:url";
import { getDomain } from "tldts";
import { tokenHash } from "./identity";

export function linkMismatch(text: string, href: string) {
  const visible = text.trim();
  if (!/^https?:\/\/\S+$/iu.test(visible) || !/^https?:\/\//iu.test(href))
    return;
  const display = registeredDomain(URL.parse(visible)?.hostname ?? "");
  const target = registeredDomain(URL.parse(href)?.hostname ?? "");
  if (display && target && display !== target) return { display, target };
}

export function redirectToken(display: string, target: string) {
  return `^redirect:${tokenHash(JSON.stringify([display, target]))}`;
}

export function registeredDomain(host: string) {
  return getDomain(host, { allowPrivateDomains: true });
}

export function lookalike(domain: string, known: Map<string, number>) {
  if (known.has(domain)) return false;
  const candidate = skeleton(domain);
  if (candidate.length < 5) return false;
  for (const [original, count] of known) {
    if (count < 3) continue;
    const expected = skeleton(original);
    if (expected.length < 5 || Math.abs(candidate.length - expected.length) > 1)
      continue;
    if (candidate === expected || singleEdit(candidate, expected)) return true;
  }
  return false;
}

function skeleton(domain: string) {
  const similar: Record<string, string> = {
    а: "a",
    е: "e",
    і: "i",
    о: "o",
    р: "p",
    с: "c",
    х: "x",
    у: "y",
    α: "a",
    ο: "o",
    ρ: "p",
    "0": "o",
    "1": "l",
  };
  return domainToUnicode(domain.split(".")[0])
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\p{Mark}-]/gu, "")
    .replace(/[аеіорсхуαορ01]/gu, (c) => similar[c]);
}

function singleEdit(left: string, right: string) {
  let i = 0;
  while (i < left.length && left[i] === right[i]) i++;
  if (left.length !== right.length)
    return (
      left.slice(i + Number(left.length > right.length)) ===
      right.slice(i + Number(right.length > left.length))
    );
  return (
    left.slice(i + 1) === right.slice(i + 1) ||
    (left[i] === right[i + 1] &&
      left[i + 1] === right[i] &&
      left.slice(i + 2) === right.slice(i + 2))
  );
}
