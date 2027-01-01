# Employer research

Whether an employer goes against your principles can seldom be read off one page. No page certifies what a company does *not* do. So WoMA describes an employer from several public pages first, in neutral words, and compares that with your principles afterwards, on this machine.

**It is off.** Until you switch on a research standard you have reviewed, research is shown on a lead and decides nothing. The product has no standard of its own.

## Three separate things

| | What it is | Who sees it |
|---|---|---|
| Dossier | Public pages about one employer with their stored words, exact quotes, and what each quote says: about whom, which activity, how connected, how large a part, how settled, and when. Also what was looked for and not found, and which pages failed | You. Codex, if it did the reading |
| Principles | Yours, in your profile | Only this machine |
| Research standard | For each principle: which activities count, which are always your call, and what has to be read before nothing found means anything | Only this machine |

A dossier has no verdict in it. The reader is told the employer, its pages and neutral questions. It is not told your principles or that anybody is looking for work.

## The five results

| Result | When | What it does, once a standard is on |
|---|---|---|
| Shown | The employer's own words or an independent record show it, today, as large a part of what it does as the standard asks, in a connection your rule excludes | Rejects, with the quotes |
| For you | Something credible that is alleged, unclear, of unknown size, about a parent or a division, or in a field you always want to be asked about | One question. Your answer holds for these words |
| Sources disagree | A denial and a finding about the same thing. What two independent publishers show is not undone by the employer's own denial | One question |
| Enough was read | Everything the standard asks for was read in full, somebody else shows who the employer is, and nothing of the kind was in it | Settles that principle until the pages are too old |
| Not enough was read | Anything less | Stays open, and says what is missing |

An empty search, a failed page, a search result, or a word that did not occur are never *enough was read*.

## What counts as read

- A page counts only if all of it was read. One that a script would have to fill, or that says next to nothing beside the frame of the site, does not, whoever says so.
- A page from which the reader quoted words that are not there does not count.
- Who the employer is has to be shown by somebody else's page that names it and names or links to its domain.
- If a source names a parent, the parent has to be looked at too. That takes a page read in full that says what the parent does or is for today. Words that are old, unclear or alleged do not do it, and are named beside what is missing.
- A page counts for whoever runs the site it ends on. Two pages of one site are one publisher.
- Investors, partners and customers are neither the employer nor independent.
- Being regulated, answering a subpoena, a rule that keeps certain customers out, and one customer among many are noted and are no connection.

## Commands

In `deploy/personal`:

| Command | |
|---|---|
| `docker compose run --rm discovery research` | Collects the pages you named in the settings, at most once in 30 days for each employer |
| `docker compose run --rm evaluation employers [--most N]` | Has Codex read collected pages, one employer unless you say more. It uses your permission like a posting does, up to 7 calls each ([inference.md](inference.md)) |
| `docker compose run --rm evaluation research` | What there is, and whether a standard is on |
| `docker compose run --rm -T evaluation research-import < dossier.json` | Keeps a reading made elsewhere: `{ "dossier": ..., "texts": { "s1": "..." } }`. Every quote is looked up again |
| `docker compose run --rm -T evaluation research-compare < standard.json` | Every open posting with and without that standard. Keeps nothing and prints the digest |
| `docker compose run --rm -T evaluation research-on --reviewed DIGEST < standard.json` | Switches it on, for the exact file that was compared |
| `docker compose run --rm evaluation research-off` | Off again. Decisions made with it are out of date at once |

## Naming the pages

In the settings ([discovery.md](discovery.md#settings)), for one employer:

```json
"other_domains": ["example.dev"],
"research": [
  { "url": "https://example.com/about", "publisher": "employer", "kind": "about" },
  { "url": "https://en.wikipedia.org/wiki/Example", "publisher": "reference_work", "kind": "encyclopedia" }
]
```

`publisher` is `employer`, `parent`, `interested`, `government`, `reference_work`, `press` or `civil_society`. A page on the employer's own domains is by the employer, and no other is. Up to 24 pages.

The collector asks for `robots.txt` first and keeps to it, waits between requests, follows at most four redirects, signs in nowhere and works around no refusal. It opens only `https` addresses that lead to the public internet, and no job board. Addresses of people and anything that looks like a key are masked before a page is stored.

## A standard

```json
{
  "schema": "woma.research-standard/1",
  "readers": ["employer-read/1"],
  "max_age_days": 90,
  "employer_pages": 3,
  "independent_publishers": 2,
  "requirements": [{
    "category": "neutral_a",
    "counts": ["gambling"], "shown_at": "material",
    "asks": ["dating"], "watches": ["advertising"],
    "always_asks": ["material_support"], "by_itself": [],
    "needs": [
      { "subject": "business", "by": "statement" },
      { "subject": "record", "by": "reading",
        "pages": [{ "publishers": ["press", "reference_work"], "kinds": ["article", "encyclopedia"] }] }
    ]
  }]
}
```

- `category` is the neutral tag of a principle in your profile.
- `counts` are activities the principle is about, and `shown_at` how large a part they have to be. `by_itself` lists connections that show it whatever the job is; for any other than its own activity or purpose you are asked whether the job takes part.
- `asks` are always your call. `watches` only where the employer lives by it.
- `always_asks` are connections worth a question even when small or past, such as a gift. Left out, all of them are.
- `needs` say what has to be known. `statement`: the pages have to say it, as it is today. `reading`: these kinds of page have to have been read in full, and may be silent. The question has to have been put to those very pages: an answer from other pages, or one in part, leaves it open. Dossiers from before this was kept say nothing about single pages, so they settle no silence until the employer is read again.

## Limits

- It is only as good as the pages. *Enough was read* means that nothing was in what was read, not that there is nothing.
- Many sites need a script to show anything, and court and company registers often forbid automated reading. Both are recorded as failures.
- Labels can be wrong. Before you switch a standard on, have some employers judged by somebody who has not seen its results, and compare.
