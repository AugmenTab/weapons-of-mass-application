# Before a new version

A posting is only understood while every link of this chain holds: discovery saves it, the queue offers it,
the permission allows a call, the real CLI answers, the reply passes the checks, the evaluation uses it, and
the page shows it. Each link has failed or could fail without any other test noticing. So:

## With every change

`.github/workflows/check.yml` does the first two on every pull request. No job there has a sign-in or can reach
OpenAI.

- [ ] Types, lint, `pnpm db:check` and all tests.
- [ ] `tests/compose/run.sh`, all parts. `reading` goes through the commands of the owner, with a stand-in for the CLI.
- [ ] `apps/worker/test/personal/semantic.test.ts` is not weakened. It fails when the call is skipped, when the
      reply is thrown away or replaced, when the evaluation ignores it, when a paused run is called complete, and when
      the count of calls is ignored.
- [ ] Employer research stays off in a new instance, and the product has no standard in it. A change to its rules or
      its words is compared with a judgement by somebody who has not seen the results.
- [ ] A change to what counts has a new ruleset, and results of the last one are saved in
      `packages/shared/test/evaluation/saved`.

## After the release, with the owner

These need the owner's sign-in and permission. **None of the checks above stands in for them.**

- [ ] `docker compose run --rm evaluation proof` ends with 0. It goes by the digest of the image, the digest of
      the CLI and the model. After a change of any of them it says *not shown*, whatever was shown before, and one
      posting has to be read again: `evaluation run --most 1`.
- [ ] `docker compose run --rm evaluation status` says `active`, and the number of postings that wait goes down with each run.
- [ ] After a change to the prompts, the checks or the model: the same postings judged with and without what Codex
      read, on identical texts. Read at least five of each outcome yourself.

A new version of the CLI also needs `packages/llm/src/access.ts` and `codex.ts` compared with its source: the names of the
fields, and the switches that keep it from using tools.
