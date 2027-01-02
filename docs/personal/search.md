# Searching LinkedIn and Indeed

With the schedule `search` on, WoMA looks for openings on LinkedIn and Indeed, reads them, holds every open posting against your background and policy, and finds out about the employers. Nobody has to start it. The page **Openings** shows everything in one list, best first, whether it came from LinkedIn, Indeed or the board of an employer. Each says where it is from.

**I applied** on an opening records in your history that you applied today, by yourself, and moves it to *Applied*. A mistake can be taken back in the history.

**Reject** turns an opening down for a reason in your own words, and moves it to *Rejected*. It is not read, assessed, verified or applied to any more, also when its text changes. The reason is kept and changes nothing about other openings. **Undo rejection** there takes it back.

*Pursue* holds back, with the reason, what lists no pay, hints at long hours or regular production support, is about leading or mentoring others, or needs a main language or skill that your background does not have. These are under *Look into*.

It submits nothing. What it concludes is advice. An application by itself still needs a verified opening and your standing permission, see [applying.md](applying.md).

## Start it

Run these in `deploy/personal`.

| | |
|---|---|
| 1. `docker compose run --rm codex login` | Signs in with your ChatGPT plan, see [inference.md](inference.md) |
| 2. `docker compose run --rm evaluation allow …` | Permits the calls. It ends by itself when your word on the account is older than 30 days: `evaluation confirm --no-credits --reload-off` gives it again |
| 3. `docker compose run --rm -T admin set-work-settings < work.json` | What it goes by, see below. `admin work-settings` copies it out |
| 4. `docker compose run --rm admin schedule search on` | Starts it: one batch a night, or a week. The first begins at once, unless the last one is done |

`docker compose run --rm evaluation report` prints the same as the page. `evaluation work --minutes 10` runs one pass by hand.

## How it reaches the two sites

Both sites forbid programs of this kind to read their pages, and let search engines do it. So WoMA opens no page of theirs. It has Codex use its web search, limited to that one site, and takes the addresses from the results that the program itself reports. An address that only the model names is dropped. A posting is read the same way, and so its words are close to the page and no exact copy. The page says so at each one.

When the same posting is on the employer's own board at Greenhouse, Lever or Ashby, it counts as that one, and the daily run replaces the words with the original. One that is on both sites under the same title, employer and place, or here already, is not shown twice. That holds only while no other number of the same site could be that job too, and otherwise each is shown by itself. An address on the employer's board settles it. What you applied to is known by its number or its address, and is then under *Applied* until you take the application back. A title alone never hides an opening: two numbers on an employer's board are two jobs, and where no number tells, the opening stays in the list and says **Possible duplicate**, and of which. When a later reading finds the employer's board, the opening there takes the place of the one from the site, which moves to *Repeats*; what you applied to or rejected stays so.

What leaves this machine: the searches from `work.json` and names of employers go to the web search. Your background, your policy and the posting go to Codex for the assessment, in a call that has no search. Name, contact details, history and principles beyond that text are never sent.

## A pass

1. Looks at the account. More than `most_of_plan` percent used: it rests, and goes on when the plan has room again.
2. Searches both sites, once in each batch. One site that fails does not stop the other.
3. In turns: reads new postings and assesses open ones, until none is left. The list is ready then, and the page says so.
4. Looks up employers, until none is left that can be. One whose pages the daily run has yet to collect is read the next night.

## One batch a night, or a week

A batch starts at `search_at` by your time zone, midnight unless you say otherwise. With `search_on` it starts only on that day of the week, and what is said below about the next night then goes for the next week. It has no time by which it must end: it ends when everything is done, and nothing is searched, read or assessed until the next night. When the machine was off at that time, it starts when the machine is back.

A pass lasts 80 minutes at most. The clock looks every ten minutes, and goes on with a batch that is not done. What waits for another try gets three passes, and is then left for the next night. The boards of employers are still read during the day, and what is new there is assessed with the next batch. The page marks what the last batch assessed as *New*.

What fails is tried again by itself: timeouts a few times, a used-up plan when it has room. A pass that breaks off, also with the machine, loses nothing that was saved. A posting worth it is looked at again after five days, since it may have closed. When its title, pay, place, duties, requirements or terms read differently then, or the board has a new text, what was said of it is taken back at once, and it waits under *Not assessed yet* until it is assessed again. Only a text that the board itself gave, and whose last reading went through within eight days, goes before what a search says. When the board stops answering, the search reading counts from its next look on, also when it says the same as before. A reading that puts the same in other words counts as a change too, which costs one more call.

An exclusion needs words of the posting that establish it, checked by fixed rules. The model alone excludes nothing. For a posting read through a search those words come from that reading and not from a copy, so look at the page before you rely on one; it stays listed under *Excluded*. A posting that is said to be closed at the first look is asked about once more after two days. A text you pasted yourself is not sent. What it doubts stays on the page.

## Postings you collected yourself

`docker compose run --rm -T evaluation import-found < found.json` takes a list of `{ "url", "title", "direct", "ruled_out" }`, such as from alert mails. `url` is the address on LinkedIn or Indeed, or null. `direct` is the employer's own posting: one at Greenhouse, Lever or Ashby is read there by the next discovery run, and any other takes the place of the advertisement when it is read. With `text`, the words of that page as you copied them, nothing is read any more. What you ruled out is kept and never read. The next pass does the rest.

## Whether a posting is still open

A web search often reads a saved copy, and an old copy says "open" and "1 day ago" for ever. So neither counts. A posting is shown under Pursue, Look into or Low priority only when the employer's board lists it now, or when its LinkedIn number or a date written out in full puts it within 30 days. Everything else is under **May have expired**. LinkedIn postings with an older number are not read or judged at all.

The numbers grow by about twelve million a month. That was measured from August to December 2026 and is in `packages/shared/src/freshness.ts`.

## What Pursue means

The posting says that the place fits, none of your rules speaks against it, and your background shows most of what the job is mostly about. Where engineers work with coding agents, agents count for the code, and a demand for years excludes nothing. A demand for three years more than you have, or for one year where nothing is said of agents, keeps an opening out of Pursue, whatever the field; four years more puts it under Low priority. So does a copy that holds only a part of the posting. Every opening shows the posting's own words for each rule, or `not stated`.

A rejection by the older fixed rules stands only where the words of the posting plainly say so. The others are judged again.

An opening that takes applications on LinkedIn or Indeed itself ranks 40 points higher. The search reads that from the page; what it does not see is `not stated`.

## `work.json`

| Field | |
|---|---|
| `background`, `policy` | Texts that go to Codex with each posting |
| `exclusions` | The part of the policy that is checked by rules (`packages/shared/src/assessment/policy.ts`) |
| `searches` | `name` and `words`: each is one search on both sites. No private words here |
| `titles`, `other_titles` | A title needs one of the first and none of the second to be read |
| `first` | Words with points. What has more is read and assessed first |
| `search_on` | `daily`, or a day such as `monday`: then there is one batch a week |
| `search_at` | `00:00`: when the batch of a night starts, by your time zone |
| `most_of_plan` | 80 |

The file stays in the volume `config`. It is in no backup, so keep your copy.

## Employers

For each posting worth it, the employer is looked up once: its own site, its job board, and pages by others. The discovery service then collects those pages, keeping to their `robots.txt`, and Codex says what they state, with their words ([employer-research.md](employer-research.md)). Unfinished research never hides an opening. What a search found about an employer verifies nothing: whose site or board it is stays your word, in the settings of [discovery.md](discovery.md).
