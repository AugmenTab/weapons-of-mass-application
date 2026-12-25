# Reading corpus

Synthetic text for measuring anything that reads a posting. Nothing here runs a parser, and no production code reads these files.

- `cases.json`: 14 postings with a full draft (`output`), the passages an owner would set aside (`reviewOnly`) and the decision after the owner has checked it (`afterOwnerReview`). `draft.test.ts` and the model reader's tests run them.
- `postings.jsonl`: 823 short texts from the tests of the removed plain-rule parser. One per line.
- `orderings.json`: the 16 sentences whose 3,360 ordered triples the parser was tested with, and what must hold for each.

## Fields in `postings.jsonl`

`given` is what the reader may assume besides the text. `work` and `pay` are the decisions for an owner in Ohio who wants fully remote work and at least USD 150,000 base pay a year:

| `work` | |
|---|---|
| `clear`, `not_remote` | The text settles it |
| `unresolved` | The text was judged unclear. Claiming either answer is a mistake |
| `not_asked` | Only pay was tested |

| `pay` | |
|---|---|
| `reaches`, `below` | The text settles it |
| `unresolved` | A base figure is there, and which one applies is unclear. Claiming either answer is a mistake |
| `none` | No comparable base figure is stated. Claiming one is a mistake |
| `not_reached` | The work already rejected it |

Two values mean the reference allows both. `facts` lists the expected facts when both decisions are settled. When it is missing, the text is unresolved, which is different from an empty list.

The references come from reviewed test expectations, so some are cautious: a careful reader may settle a few `unresolved` texts correctly. Count those as differences to look at, not as errors. Requirements were not part of these tests and are not listed.
