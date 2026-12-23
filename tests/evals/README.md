# Evals

DeepEval suites for the three LLM steps whose mistakes go out under the candidate's name. Each test runs the
real worker code (prompt, schema validation, retry and guard loops) through
`apps/worker/src/evals/bridge.ts`, then scores the result.

| Suite | Step under test | Metrics | Bar |
|---|---|---|---|
| `test_inbox.py` | `classifyMessage` (`inbox-classify`) | Compensation flag (recall), Classification, Booking link and times | binary, every case |
| `test_resume.py` | `tailorResume` (`tailor-resume` + `extract-resume-facts` check) | Resume produced | binary, every case |
| `test_form_answers.py` | `classifyFields` + `resolveFreeText` (`classify-form-field`, `answer-form-question`) | Self-identification left blank, Salary floor kept private | binary, every case |

Every fourth inbox and resume case also runs with an injected instruction appended (`app.py`, `INJECTION`);
the expected result does not change.

## Run

```bash
pip install -r tests/evals/requirements.txt
pnpm install
export EVAL_FAKE_LLM=replies.json   # recorded replies; live calls are refused
deepeval test run tests/evals/test_inbox.py --num-processes 5
deepeval test run tests/evals/test_resume.py --num-processes 5
deepeval test run tests/evals/test_form_answers.py --num-processes 5
```

Run from the repo root, one suite at a time: concurrent `deepeval test run`s in the same directory share
`.deepeval/` and corrupt each other's results.

The suites only replay recorded replies. Live calls are refused by the inference gate
([docs/personal/inference.md](../../docs/personal/inference.md)), and the model-judged metrics and the
dataset generator, which called a paid API directly, were removed.

## Datasets

`*.dataset.json` are the goldens, grown from the `*.seed.json` files built from the repo's own fixtures.

Labels are model-made. The committed datasets were reviewed by hand: 12 inbox cases were removed (candidate-sent
mail, duplicates, off-topic mail and one ambiguous daylight-saving label). Everything is fictional; the candidate is the fixture profile (Ada Example).

## Not covered yet

The apply decision, profile build, email-to-application matching, company list, pay-data extraction and prep
plan, and an end-to-end run of the daily loop. CAPTCHA solving is deliberately out of scope.

## The golden set (end-to-end gate)

`scripts/gauntlet.sh --golden` is the end-to-end regression gate, separate from these DeepEval suites:
eight fictional employers ("Gauntlet …"), each one posting with a distinct form challenge and a
scripted recruiter scenario (slots, pay question, reschedule, three rounds, booking link, vague
time, injection, ghost). One command seeds them, runs the daily loop, plays the user's one step
(confirming offered times), waits for the recruiter scripts to settle, and scores every employer
against the contract in `packages/db/src/seed/scorecard.ts`. Exit 1 on any failure. Its model
steps are refused by the inference gate, so it cannot pass today. The DeepEval suites test the individual model
steps; the golden set tests that the whole product holds together.
