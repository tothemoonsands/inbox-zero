import { providerAuthenticationFailed } from "@/utils/spam/authentication";
import { simpleParser } from "mailparser";
import type { ParsedMessage } from "@/utils/types";

export async function parseExample(row: {
  sourceId: number;
  rawMessage: string;
}) {
  const parsed = await simpleParser(Buffer.from(row.rawMessage, "base64"));
  const headers: Record<string, string> = {};
  for (const header of parsed.headerLines ?? []) {
    const value = header.line.replace(/^[^:]+:\s*/u, "");
    headers[header.key] = headers[header.key]
      ? `${headers[header.key]}\n${value}`
      : value;
  }
  const message: ParsedMessage = {
    providerAuthenticationFailed: (
      ["google", "icloud", "microsoft"] as const
    ).some((provider) =>
      providerAuthenticationFailed(
        provider,
        (parsed.headerLines ?? []).map(({ key, line }) => ({
          name: key,
          value: line.slice(line.indexOf(":") + 1),
        })),
      ),
    ),
    id: String(row.sourceId),
    threadId: String(row.sourceId),
    historyId: "",
    date: parsed.date?.toISOString() ?? "",
    subject: parsed.subject ?? "",
    snippet: "",
    inline: [],
    headers: {
      ...headers,
      from: parsed.from?.text ?? headers.from ?? "",
      "reply-to": parsed.replyTo?.text ?? headers["reply-to"],
      to: headers.to ?? "",
      subject: parsed.subject ?? headers.subject ?? "",
      date: headers.date ?? "",
    },
    textHtml: typeof parsed.html === "string" ? parsed.html : undefined,
    textPlain: parsed.text ?? undefined,
  };
  return message;
}
