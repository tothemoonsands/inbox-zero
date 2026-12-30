import { beforeEach, describe, expect, it, vi } from "vitest";
import { getMockMessage } from "@/__tests__/helpers";
import prisma from "@/utils/__mocks__/prisma";
import type { EmailProvider } from "@/utils/email/types";
import { tokenizeMessage } from "./tokenizer";
import { filterHistory } from "./history";
import { filterSpam } from "./gate";
import { enabledSpamModel, resolveSpamTokens } from "./store";

vi.mock("@/utils/prisma");
vi.mock("./history", () => ({ filterHistory: vi.fn() }));
vi.mock("./store", () => ({
  enabledSpamModel: vi.fn(),
  resolveSpamTokens: vi.fn(),
  withSpamMessageLock: vi.fn(
    (_accountId: string, _messageKey: string, action: () => Promise<unknown>) =>
      action(),
  ),
}));
vi.mock("./media", () => ({
  extractSpamFeatures: vi.fn(
    async (message: Parameters<typeof tokenizeMessage>[0]) =>
      tokenizeMessage(message),
  ),
}));

const message = {
  ...getMockMessage({ labelIds: ["INBOX", "UNREAD"] }),
  headers: {
    ...getMockMessage().headers,
    "message-id": "<spam-test@example.test>",
  },
};
const provider = {
  isSentMessage: vi.fn(() => false),
  markMessageSpam: vi.fn(async () => undefined),
  markMessagesReadState: vi.fn(async () => undefined),
  getMessage: vi.fn(),
  getMessageByRfc822MessageId: vi.fn(),
};
const args = {
  emailAccountId: "account",
  message,
  provider: provider as unknown as EmailProvider,
};

beforeEach(() => {
  vi.resetAllMocks();
  provider.isSentMessage.mockReturnValue(false);
  vi.mocked(filterHistory).mockResolvedValue({
    domains: new Map(),
    names: new Map(),
    good: [],
    spam: [],
  });
  vi.mocked(enabledSpamModel).mockResolvedValue({
    id: "model",
    goodMessages: 10,
    spamMessages: 10,
    bias: 0,
    threshold: 0.9,
    revision: 1,
  } as never);
  vi.mocked(resolveSpamTokens).mockResolvedValue([
    { token: "offer", occurrences: 1, good: 0, spam: 10 },
  ] as never);
  prisma.spamTraining.findUnique.mockResolvedValue(null);
  prisma.spamDecision.findUnique.mockResolvedValue(null);
  prisma.spamDecision.upsert.mockResolvedValue({
    movedAt: null,
    moveStartedAt: null,
  } as never);
});

describe("spam read state", () => {
  it("marks only the detected spam message read before moving it to Junk", async () => {
    await expect(filterSpam(args)).resolves.toMatchObject({ spam: true });

    expect(provider.markMessagesReadState).toHaveBeenCalledExactlyOnceWith(
      [message.id],
      true,
    );
    expect(provider.markMessageSpam).toHaveBeenCalledExactlyOnceWith(
      message.id,
    );
    expect(
      provider.markMessagesReadState.mock.invocationCallOrder[0],
    ).toBeLessThan(provider.markMessageSpam.mock.invocationCallOrder[0]);
    expect(prisma.spamDecision.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { movedAt: expect.any(Date) } }),
    );
  });

  it("leaves the move retryable when marking read fails", async () => {
    provider.markMessagesReadState.mockRejectedValueOnce(new Error("Offline"));

    await expect(filterSpam(args)).rejects.toThrow("Offline");

    expect(provider.markMessageSpam).not.toHaveBeenCalled();
    expect(prisma.spamDecision.update).not.toHaveBeenCalled();
    await expect(filterSpam(args)).resolves.toMatchObject({ spam: true });
    expect(provider.markMessageSpam).toHaveBeenCalledExactlyOnceWith(
      message.id,
    );
  });

  it.each([
    false,
    true,
  ])("marks confirmed Junk read when recovering an interrupted move (relocated: %s)", async (relocated) => {
    prisma.spamDecision.findUnique.mockResolvedValue({
      verdict: "spam",
      score: 0.99,
      movedAt: null,
      moveStartedAt: new Date(),
    } as never);
    const current = {
      ...message,
      id: relocated ? "relocated-message" : message.id,
      labelIds: ["SPAM", "UNREAD"],
    };
    if (relocated) {
      provider.getMessage.mockRejectedValueOnce(new Error("Message moved"));
      provider.getMessageByRfc822MessageId.mockResolvedValue(current);
    } else {
      provider.getMessage.mockResolvedValue(current);
    }

    await expect(filterSpam(args)).resolves.toMatchObject({ spam: true });

    expect(provider.markMessagesReadState).toHaveBeenCalledExactlyOnceWith(
      [current.id],
      true,
    );
    expect(provider.markMessageSpam).not.toHaveBeenCalled();
  });

  it("does not mark a manually rescued message read during move recovery", async () => {
    prisma.spamDecision.findUnique.mockResolvedValue({
      verdict: "spam",
      score: 0.99,
      movedAt: null,
      moveStartedAt: new Date(),
    } as never);
    provider.getMessage.mockResolvedValue(message);

    await expect(filterSpam(args)).rejects.toThrow("uncertain");

    expect(provider.markMessagesReadState).not.toHaveBeenCalled();
    expect(provider.markMessageSpam).not.toHaveBeenCalled();
  });

  it("does not mark good messages read", async () => {
    vi.mocked(resolveSpamTokens).mockResolvedValue([]);

    await expect(filterSpam(args)).resolves.toMatchObject({ spam: false });

    expect(provider.markMessagesReadState).not.toHaveBeenCalled();
    expect(provider.markMessageSpam).not.toHaveBeenCalled();
  });

  it("does not mark spam read in test mode", async () => {
    await expect(filterSpam({ ...args, isTest: true })).resolves.toMatchObject({
      spam: true,
    });

    expect(provider.markMessagesReadState).not.toHaveBeenCalled();
    expect(provider.markMessageSpam).not.toHaveBeenCalled();
  });
});

describe("sender impersonation", () => {
  beforeEach(() => {
    vi.mocked(filterHistory).mockResolvedValue({
      domains: new Map([
        ["northstar.co.uk", 5],
        ["delivery.test", 1],
      ]),
      spam: [],
      good: [],
      names: new Map([
        [
          "northstar",
          [
            { domain: "mail.northstar.co.uk", messages: 5 },
            { domain: "delivery.test", messages: 1 },
          ],
        ],
      ]),
    });
    vi.mocked(resolveSpamTokens).mockResolvedValue([
      { token: "F:Northstar", occurrences: 1, good: 10, spam: 0 },
      { token: "payment", occurrences: 1, good: 0, spam: 4 },
    ] as never);
  });

  it.each([
    ['"NORTHSTAR" <billing@northstar.co.uk.other.test>', "help@other.test"],
    ["North\u200bstar <billing@other.test>", undefined],
    ["Northstar <billing@northstar.co.uk>", "Support <help@other.test>"],
    ["Northstar <billing@northstar.net>", undefined],
  ])("catches an unfamiliar domain despite familiar words in %s", async (from, replyTo) => {
    const headers = { ...message.headers, from, "reply-to": replyTo };
    const result = await filterSpam({
      ...args,
      message: { ...message, headers },
    });
    expect(result?.spam).toBe(true);
    expect(provider.markMessageSpam).toHaveBeenCalledWith(message.id);
  });

  it.each([
    ["Northstar <billing@info.northstar.co.uk>", "help@northstar.co.uk"],
    ["Northstar <help@delivery.test>", undefined],
    ["Team using Northstar <admin@company.test>", "support@vendor.test"],
    ["northstar@company.test", undefined],
  ])("leaves %s to normal scoring", async (from, replyTo) => {
    const headers = { ...message.headers, from, "reply-to": replyTo };
    const result = await filterSpam({
      ...args,
      message: { ...message, headers },
    });
    expect(result?.spam).toBe(false);
    expect(provider.markMessageSpam).not.toHaveBeenCalled();
  });

  it("does not send a legitimate new delivery service to Junk on identity alone", async () => {
    vi.mocked(resolveSpamTokens).mockResolvedValue([]);
    const headers = { ...message.headers, from: "Northstar <mail@new.test>" };
    expect(
      (await filterSpam({ ...args, message: { ...message, headers } }))?.spam,
    ).toBe(false);
  });

  it("does not assume a new name or one past message establishes a company", async () => {
    vi.mocked(filterHistory).mockResolvedValue({
      domains: new Map(),
      names: new Map([["example", [{ domain: "example.org", messages: 1 }]]]),
      spam: [],
      good: [],
    });
    for (const name of ["1Password", "Example"]) {
      const headers = { ...message.headers, from: `${name} <info@other.test>` };
      expect(
        (await filterSpam({ ...args, message: { ...message, headers } }))?.spam,
      ).toBe(false);
    }
  });

  it("learns legitimate domains and exceptions from corrections without imported history", async () => {
    vi.mocked(filterHistory).mockResolvedValue({
      domains: new Map(),
      names: new Map(),
      spam: [],
      good: [],
    });
    const counts = new Map<string, number>();
    vi.mocked(resolveSpamTokens).mockImplementation(async (_, tokens) => [
      {
        token: "payment",
        occurrences: 1,
        good: 0,
        spam: 4,
        hash: "payment",
        lookupHash: "payment",
      },
      ...[...tokens]
        .filter(
          ([token]) =>
            token.startsWith("^sender:") ||
            token.startsWith("^aligned-name:") ||
            token.startsWith("F:"),
        )
        .map(([token, occurrences]) => ({
          token,
          occurrences,
          hash: token,
          lookupHash: token,
          good: counts.get(token) ?? 0,
          spam: 0,
        })),
    ]);
    function sample(domain: string) {
      return {
        ...message,
        headers: { ...message.headers, from: `Acme Tools <mail@${domain}>` },
      };
    }
    for (const token of tokenizeMessage(sample("acmetools.org")).tokens.keys())
      counts.set(token, 3);
    const vendor = sample("delivery.test");
    expect(
      (await filterSpam({ ...args, message: vendor, isTest: true }))?.spam,
    ).toBe(true);
    for (const token of tokenizeMessage(vendor).tokens.keys())
      counts.set(token, 1);
    expect(
      (await filterSpam({ ...args, message: vendor, isTest: true }))?.spam,
    ).toBe(false);
  });

  it("honors a manual rescue even for a mismatched identity", async () => {
    prisma.spamTraining.findUnique.mockResolvedValue({
      label: "good",
    } as never);
    const headers = { ...message.headers, from: "Northstar <mail@other.test>" };
    await expect(
      filterSpam({ ...args, message: { ...message, headers } }),
    ).resolves.toMatchObject({ spam: false, corrected: true });
    expect(provider.markMessageSpam).not.toHaveBeenCalled();
  });
});
