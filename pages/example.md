## Repeated tool output at a four-result interval

Synthetic Codex example prepared with wdmtg v{{VERSION}}. No real session content is attached.

- The overlap check covers all 48 accepted tool results. The full trace has 48 usage observations and 1,718,616 observed tokens.
- From results #13 to #48 (JSONL lines 40–145), results four positions apart share 76.5% of their distinct long lines on average across 32 pairs.
- Start with #13 and #17 (lines 40 and 52). They share 31 of the 41 lines in their combined set. Each contains 36 distinct long lines.
- Between the first and last matching result rows, 35 usage observations record 892,736 uncached input tokens, 611,914 cache read tokens and 35,490 output tokens. The interval total is 1,540,140.
- The control uses the same outputs in a different order. Both show 59.9% repeated long lines overall. Only the original order produced a four-step match in this pair of examples.

**Question for review**
Did each check have new information to act on? Compare the preceding action and any progress signal before assuming a retry was unnecessary.

The counters come from nearby log rows. They cannot show which tool caused the usage, how much could be saved or whether a retry was intentional. Review even aggregate data before sharing.

[Counting rules](https://github.com/lukiiiz22/where-did-my-tokens-go/blob/v{{VERSION}}/docs/method.md)
