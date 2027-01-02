# Automatic discovery

One command reads public job sources and saves what it finds as ordinary leads. It never applies, signs in, opens a mailbox, calls a model, writes to anyone or records an application. Afterwards it judges the postings it could read by fixed rules: whether each suits you ([evaluation.md](evaluation.md)) and, for employers in your settings, who is behind it ([verification.md](verification.md)). What the rules cannot settle waits for you.

## Commands

| Command | What it does |
|---|---|
| `docker compose run --rm discovery run` | One run now. |
| `docker compose run --rm discovery due` | Runs if the daily run is due and not done yet. The schedule asks this. |
| `docker compose run --rm discovery research` | Collects the public pages you named about employers. See [employer-research.md](employer-research.md). |
| `docker compose run --rm discovery status` | The last five runs and what each source answered. |
| `docker compose run --rm admin schedule discovery on` | Turns the schedule on, and `off` turns it off. |

Run them in `deploy/personal`, see [operating.md](operating.md). Results are on the **Leads** page under *Found automatically*.

## Sources

| Source | What is read | Needs setup |
|---|---|---|
| Hacker News hiring thread | This month's thread, for links to Ashby, Greenhouse and Lever postings and boards | No |
| Hacker News job stories | The newest 30 job stories | No |
| Ashby, Greenhouse and Lever boards | Every board you list, every board another source points to, and every board of a posting that is already followed | No |
| LinkedIn and Indeed alerts | Messages in one local folder | Yes |

A board that a feed or an alert points to is read through its public interface. No other address from a feed, a message or a posting is ever opened. A LinkedIn or Indeed job is therefore kept with its address and without its text. A board that was found this way has the role `unknown`: that somebody links to it does not show who runs it.

A posting is kept when its title contains one of your words, or when a source named it. The others are only counted. So every Ashby, Greenhouse or Lever posting that the hiring thread links to becomes a lead, whatever its title: the words around a link are often no title at all. From a board that it links to as a whole, only the titles with your words are kept.

One run reads up to 200 boards: yours every time, then those that have waited longest. The rest are first in line the next time.

## Settings

Optional. Store them with `docker compose run --rm -T admin set-settings < ~/woma-private/discovery.json`. These are the defaults, with two boards and a folder as an example:

```json
{
  "boards": ["https://boards.greenhouse.io/example", "https://jobs.eu.lever.co/example"],
  "titles": ["engineer", "developer"],
  "hacker_news": true,
  "alerts_folder": "/alerts",
  "alerts_expected_days": 3,
  "at": "08:00",
  "timezone": "America/Chicago"
}
```

### Employers and reference pages

These are optional. Without them postings are still judged, but none is verified.

```json
{
  "employers": [
    {
      "name": "Example",
      "domain": "example.com",
      "boards": ["https://jobs.lever.co/example"],
      "pages": ["https://example.com/careers"]
    }
  ],
  "references": [
    {
      "url": "https://register.example.org/search?q={name}",
      "sentence": "{name} is an active registered company.",
      "shows": "registered"
    },
    {
      "url": "https://watch.example.org/{domain}",
      "sentence": "No entries were found for {domain}.",
      "shows": "nothing_found",
      "category": "the_category_of_your_principle"
    }
  ]
}
```

- `boards` are watched like the ones above. `pages` have to be on the employer's own domain and are searched for a link to exactly that board.
- A `sentence` counts only as a whole paragraph, or with its full stop between other sentences of one, once, with nothing unfinished before it and no denial beside it, on a page that somebody other than the employer runs. Read the page before you add it: this is your judgement, and it is applied to every employer in the list.
- Every principle you approved needs a page of its own. Without one, the opening stays in review.
- These pages are read about once a week, when a posting that suits you needs them. Pages that need a script to show their text cannot be read.

An unknown or wrong setting stops the command with the name of the setting. Without `timezone` the instance's own is used.

## The daily run

The schedule is off until you turn it on. Then it asks every fifteen minutes, and once when it starts, whether the run for the newest `at` has happened. So a missed run is made up for once, and several missed days are one run. Two triggers at the same moment start one run: the claim is in the database. A run that breaks off is taken over after 15 minutes, and one day is tried three times at most.

On a day when the clocks skip `at`, it runs an hour later. When the clocks repeat it, the first one counts.

## Job alerts

1. In LinkedIn or Indeed, turn on e-mail alerts for your searches.
2. In your mail provider, let a filter put those messages into a folder of their own.
3. Synchronize only that folder to this machine as a Maildir, with a tool such as `mbsync` or `offlineimap` that you set up and schedule yourself. WoMA never sees the account or its password.
4. In `deploy/personal/.env`, set `WOMA_ALERTS` to its full path and `COMPOSE_FILE=compose.yaml:compose.alerts.yaml`. In the settings, set `"alerts_folder": "/alerts"`. The folder keeps the rights it has, also when only you can read it: `alerts-copy` reads it as you, has no network, and keeps a copy that only discovery can read. A new message is there within about ten seconds, or a minute when the folder is large. While stop is on it reads nothing. It copies whether or not the schedule is on. When the folder cannot be read, the copy is removed, and the source says **The mail folder could not be read just now** while the others are read all the same; the same goes for a copy that is older than three minutes, or that was not finished. This is made for rootless Docker; otherwise set `WOMA_ALERTS_USER` as well, see `.env.example`.

Saving messages into the folder by hand works too. Each message is read once, by its content. Links are not followed, trackers are dropped, anything but a regular file is passed over, and nothing a message says is taken as an instruction.

The source says **Nothing arrives** when no message came for `alerts_expected_days`, and **Not there** when the folder is gone. Then check the synchronizer, not WoMA.

## What the words mean

| Word | Meaning |
|---|---|
| new | Saved as a lead |
| changed | Its text is different. Earlier decisions on it have to be made again |
| verified, waiting for you | What judging came to in that run. *What the rules could not settle* counts the reasons. *now:* says where a lead stands today, if that changed |
| the text you saved is not what the board says now | Your text stays, and the posting is not judged by it. Compare the two on the posting's page |
| no longer listed | The whole board was read and it was not there. Not proof that it is closed, but decisions have to be made again |
| without their text | Only an address is known, or the posting could not be read. Open it and paste the text, or leave it |
| not compared, read only in part | The board answered with listings that could not be read or have no title, came without their description (a footer or a list of terms is none) or gave the address of another posting. Your text and your decisions stay as they are until the whole board can be read, and the posting is not judged by its old text |
| links that name no job clearly | An address without a job number, or with two different ones. Nothing is guessed from it |
| could not be read | The source did not answer, or not in a form that can be read. Nothing is concluded, no decision changes and the other sources are read all the same |

A posting is the same one when its board, region, employer name on the board and number are the same, never because of its title. For LinkedIn, Indeed and Hacker News it is the job number. Leads and the application history use the same rule, so an application marks that one posting and no other with the same number elsewhere. If you recorded only the provider and the number, without an address, every board counts. An employer's own page with a Greenhouse number, such as `acme.com/jobs?gh_jid=42`, is the posting 42 on the board `acme`: the number and the name of the site both have to fit. It is not matched when the address holds a second number, when the site only hosts pages of others, or on a European board, since the address does not say the region.

One you added by hand is joined, whichever came first, and keeps your text until the source says something new.

## Privacy

Requests go to four public interfaces: Greenhouse, Lever, Ashby and Hacker News, to the pages in your settings, and to the public application form of a posting that suits you, which is read and never filled in. A reference page learns which employer you look up. Requests carry no name, account, cookie or profile fact, though these sites see your network address and which boards are read. Redirects are refused. Passwords, tokens and codes are cut from texts and addresses before saving. Whole boards are not kept, only counts and the postings that became leads.

## Stopping and recovering

- `docker compose run --rm admin stop` stops a run before its next request and before anything more is saved. After `admin resume` the day's run is made up for.
- A backup pauses discovery the same way.
- `docker compose run --rm admin schedule discovery off` ends the schedule.
- To go back to the code before postings were judged, restore a backup made before that. The earlier code does not know `evaluation/8`, and going back to it over newer data was not tried.
- To go back to the code before discovery, end the schedule first. The four `discovery_*` tables can stay; the earlier code does not use them, and the leads that were found remain ordinary leads.

| Message | What to do |
|---|---|
| `there is no personal instance yet` | `docker compose up -d` |
| `another run is still going` | Nothing. If it broke off, it is taken over within 15 minutes |
| `this run failed too often` | See `status`, then `run` once the cause is gone |
| a setting and what is wrong with it | Correct the setting that is named |

## Not covered

Employers' own career pages, other boards, and the text of LinkedIn and Indeed jobs. A link in the hiring thread to an employer's own site is not followed either, also when the jobs behind it are on one of the three providers.

## Tried on real sources

On 27 December 2026 this command read the hiring thread, the job stories and 36 boards that employers link to on their own sites, about 2,800 listings on Greenhouse, Lever and Ashby. For every configured board the number of listings and of matching titles was what its public interface gave when asked separately, and a second run changed nothing. The tests in the repository use made-up sources only. Job alerts have not been tried with real mail.

What it showed: a posting is almost never read in full by rules, so none was cleared without its owner; see [evaluation.md](evaluation.md). Ashby marks hybrid work as remote in one of its two fields, so only the other one counts.
