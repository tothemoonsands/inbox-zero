import { describe, expect, it } from "vitest";
import { benchmark } from "./benchmark";
import { templatePhrases } from "./campaign";

describe("offline spam benchmark", () => {
  it("never trains on the evaluated message, including duplicate copies", () => {
    const examples = Array.from({ length: 40 }, (_, i) => ({
      key: String(i),
      label: i % 2 ? ("spam" as const) : ("good" as const),
      tokens: new Map([[`unique${i}`, 1]]),
    }));
    const result = benchmark([...examples, ...examples]);
    expect(result.duplicates).toBe(40);
    expect(result.current).toMatchObject({
      missedSpam: 20,
      falsePositives: 0,
      caughtSpam: 0,
      goodDelivered: 20,
    });
    expect(benchmark(examples.reverse()).current).toEqual(result.current);
  });

  it("uses only the other folds to learn shared evidence and quarantines conflicting labels", () => {
    const examples = Array.from({ length: 40 }, (_, i) => ({
      key: String(i),
      label: i % 2 ? ("spam" as const) : ("good" as const),
      tokens: new Map([[i % 2 ? "bad" : "ordinary", 1]]),
    }));
    const result = benchmark([...examples, { ...examples[0], label: "spam" }]);
    expect(result.conflicts).toBe(1);
    expect(result.current).toMatchObject({
      missedSpam: 0,
      falsePositives: 0,
      caughtSpam: 20,
      goodDelivered: 19,
    });
    expect(result.current.recall).toBe(1);
  });

  it("detects repeated templates across deliveries with different links", () => {
    const message =
      "Each of these different words creates another sample phrase so that the template has enough distinct context for a meaningful comparison between messages from separate deliveries with rotating links";
    const examples = Array.from({ length: 40 }, (_, i) => ({
      key: String(i),
      label: i % 2 ? ("spam" as const) : ("good" as const),
      tokens: new Map<string, number>(),
      phrases: templatePhrases(
        i % 2 ? `${message} https://example.test/${i}` : "short signature",
      ),
    }));
    const result = benchmark(examples);
    expect(result.baseline.caughtSpam).toBe(0);
    expect(result.current).toMatchObject({
      caughtSpam: 20,
      falsePositives: 0,
    });
  });
});
