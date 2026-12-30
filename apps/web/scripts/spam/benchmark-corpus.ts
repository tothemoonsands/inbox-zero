import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { z } from "zod";
import { benchmark } from "@/utils/spam/benchmark";
import { templatePhrases } from "@/utils/spam/campaign";
import { tokenHash } from "@/utils/spam/identity";
import { readCorpusLines } from "@/utils/spam/import-stream";
import { tokenizeMessage, TOKENIZER_VERSION } from "@/utils/spam/tokenizer";
import { parseExample } from "./parse-example";

const record = z.object({
  label: z.enum(["good", "spam"]),
  rawMessage: z.string().nullable(),
});

async function main() {
  const { values } = parseArgs({
    options: {
      source: { type: "string" },
      threshold: { type: "string", default: "0.9" },
    },
  });
  const threshold = Number(values.threshold);
  if (!values.source || !(threshold > 0 && threshold < 1)) {
    console.error(
      "Use --source PRIVATE_BUNDLE (or - for JSONL on stdin) [--threshold 0.9]",
    );
    process.exitCode = 1;
    return;
  }
  const input =
    values.source === "-" ? "-" : resolve(values.source, "messages.jsonl");
  const examples = [];
  let missing = 0;
  let unreadable = 0;
  for await (const line of readCorpusLines(input)) {
    const { label, rawMessage } = record.parse(JSON.parse(line));
    if (!rawMessage) {
      missing++;
      continue;
    }
    try {
      const message = await parseExample({
        sourceId: examples.length,
        rawMessage,
      });
      const { tokens, sender, links } = tokenizeMessage(message);
      // Ignore delivery headers so multiple deliveries of a copy cannot cross folds.
      const content =
        message.textPlain?.trim() ||
        message.textHtml?.trim() ||
        message.headers.subject ||
        rawMessage;
      const key = tokenHash(content.replace(/\s+/gu, " "));
      examples.push({
        label,
        key,
        tokens,
        sender,
        links,
        authenticationFailed: message.providerAuthenticationFailed,
        phrases: templatePhrases(message.textPlain ?? ""),
      });
    } catch {
      unreadable++;
    }
  }
  const results = benchmark(examples, threshold);
  console.log(
    JSON.stringify(
      { version: TOKENIZER_VERSION, missing, unreadable, ...results },
      null,
      2,
    ),
  );
  if (unreadable) process.exitCode = 1;
}

main().catch(() => {
  console.error(
    "Benchmark failed. Check the input format and supply examples from both classes.",
  );
  process.exitCode = 1;
});
