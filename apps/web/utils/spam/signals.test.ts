import { describe, expect, it } from "vitest";
import { getMockMessage } from "@/__tests__/helpers";
import { tokenizeMessage } from "./tokenizer";
import { providerAuthenticationFailed } from "./authentication";
import { assessMail } from "./risk";
import { senderFeatures } from "./sender";
import { lookalike, linkMismatch, redirectToken } from "./signals";
import { matchesCampaign, templatePhrases } from "./campaign";

describe("complementary spam evidence", () => {
  it("compares visible URLs across inline markup without fetching either URL", () => {
    const message = getMockMessage({
      textHtml:
        '<a href="https://other.test/redirect"><b>https://</b>login.company.test</a>',
    });
    const links = tokenizeMessage(message).links;
    expect(links).toEqual([{ display: "company.test", target: "other.test" }]);
    expect(
      linkMismatch("https://login.company.co.uk", "https://mail.company.co.uk"),
    ).toBeUndefined();
    expect(
      linkMismatch("Manage account", "https://other.test"),
    ).toBeUndefined();
  });

  it("detects typos and mixed-script names but ignores short and familiar domains", () => {
    const known = new Map([
      ["northstar.test", 5],
      ["northstars.test", 1],
      ["cat.test", 7],
    ]);
    expect(lookalike("northsatr.test", known)).toBe(true);
    expect(lookalike("nоrthstar.test", known)).toBe(true);
    expect(lookalike("northstars.test", known)).toBe(false);
    expect(lookalike("cot.test", known)).toBe(false);
    expect(lookalike("different.test", known)).toBe(false);
  });

  it("requires receiver evidence and ignores injected later results or a forwarded SPF failure", () => {
    const trace = {
      name: "Received",
      value: "from mail.test by mx.google.com with ESMTPS",
    };
    const failure = {
      name: "Authentication-Results",
      value: "mx.google.com; dmarc=fail header.from=example.test",
    };
    expect(providerAuthenticationFailed("google", [trace, failure])).toBe(true);
    expect(providerAuthenticationFailed("google", [failure])).toBe(false);
    expect(
      providerAuthenticationFailed("google", [
        trace,
        { ...failure, value: "mx.google.com; spf=fail; dkim=pass; dmarc=pass" },
        failure,
      ]),
    ).toBe(false);
    expect(
      providerAuthenticationFailed("google", [
        trace,
        { ...failure, value: "sender.test; spf=fail; dkim=fail" },
      ]),
    ).toBe(false);
    expect(
      providerAuthenticationFailed("icloud", [
        { ...trace, value: "from mail.test by mx01.mail.icloud.com" },
        { ...failure, value: "mx01.mail.icloud.com; spf=fail; dkim=fail" },
      ]),
    ).toBe(true);
    expect(
      providerAuthenticationFailed("microsoft", [
        { ...trace, value: "from mail.test by mx.mail.protection.outlook.com" },
        { ...failure, value: "spf=fail; dkim=fail; dmarc=fail" },
      ]),
    ).toBe(true);
  });

  it("requires two independent Junk examples and lets a rescue veto a campaign", () => {
    const phrases = templatePhrases(
      "a sequence of ordinary words that is long enough to form several different short phrases for testing the detection of repeated campaign texts across multiple deliveries without matching only signatures https://example.com",
    );
    expect(matchesCampaign(phrases, [phrases], [])).toBe(false);
    expect(matchesCampaign(phrases, [phrases, phrases], [])).toBe(true);
    expect(matchesCampaign(phrases, [phrases, phrases], [phrases])).toBe(false);
  });

  it("uses independent evidence for new domains and respects familiar senders", () => {
    const sender = senderFeatures(
      getMockMessage({ from: "Service <hello@unknown.test>" }).headers,
    );
    const words = [
      { token: "F:Service", good: 80, spam: 0, occurrences: 1 },
      { token: "offer", good: 0, spam: 60, occurrences: 1 },
    ];
    const history = {
      domains: new Map<string, number>(),
      names: new Map(),
      spam: [],
      good: [],
    };
    const input = {
      words,
      history,
      sender,
      model: { good: 100, spam: 100, bias: 0 },
    };
    expect(assessMail(input).score).toBeGreaterThan(0.99);
    history.domains.set("unknown.test", 1);
    expect(assessMail(input).score).toBeLessThan(0.9);
  });

  it("requires corroboration for authentication failures and remembers a legitimate redirect", () => {
    const input = {
      links: [{ display: "example.test", target: "vendor.test" }],
      history: {
        domains: new Map([["example.test", 3]]),
        names: new Map(),
        spam: [],
        good: [],
      },
      model: { good: 100, spam: 100, bias: 0 },
      words: [{ token: "offer", good: 2, spam: 8, occurrences: 1 }],
      authenticationFailed: true,
    };
    expect(assessMail(input).score).toBeGreaterThan(0.9);
    input.words.push({
      token: redirectToken("example.test", "vendor.test"),
      good: 1,
      spam: 0,
      occurrences: 1,
    });
    const result = assessMail(input);
    expect(result.warnings).not.toContain("link-domain-mismatch");
    expect(result.score).toBeLessThan(0.9);
  });
});
