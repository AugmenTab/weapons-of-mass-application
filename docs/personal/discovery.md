# Automatic discovery

One command reads public job sources and saves what it finds as ordinary leads. It never applies, signs in, opens a mailbox, calls a model, writes to anyone or records an application. Whether a lead suits you ([evaluation.md](evaluation.md)) and who is behind it ([verification.md](verification.md)) is decided afterwards, as for a lead you add yourself.

## Commands

| Command | What it does |
|---|---|
| `pnpm personal:discover run` | One run now. |
| `pnpm personal:discover due` | Runs if the daily run is due and not done yet. The timer calls this. |
| `pnpm personal:discover status` | The last five runs and what each source answered. |
| `pnpm personal:discover timer` | Prints the two systemd files and changes nothing. `--install` writes and enables them for your user; `--remove` takes them away. |

The instance has to be up (`pnpm personal:up`). Results are on the **Leads** page under *Found automatically*.

## Sources

| Source | What is read | Needs setup |
|---|---|---|
| Hacker News hiring thread | This month's thread, for links to Ashby, Greenhouse and Lever postings | No |
| Hacker News job stories | The newest 30 job stories | No |
| Ashby, Greenhouse and Lever boards | Every board you list, every board another source points to, and every board of a posting that is already followed | No |
| LinkedIn and Indeed alerts | Messages in one local folder | Yes |

A board that a feed or an alert points to is read through its public interface. No other address from a feed or a message is ever opened. A LinkedIn or Indeed job is therefore kept with its address and without its text. A board that was found this way has the role `unknown`: that somebody links to it does not show who runs it.

A posting is kept when its title contains one of your words, or when a source named it. The others are only counted. So every Ashby, Greenhouse or Lever posting that the hiring thread links to becomes a lead, whatever its title: the words around a link are often no title at all.

One run reads up to 200 boards: yours every time, then those that have waited longest. The rest are first in line the next time.

## Settings

`~/.local/share/woma/config/discovery.json` is optional. These are the defaults, with two boards and a folder as an example:

```json
{
  "boards": ["https://boards.greenhouse.io/example", "https://jobs.eu.lever.co/example"],
  "titles": ["engineer", "developer"],
  "hacker_news": true,
  "alerts_folder": "/home/me/Mail/job-alerts",
  "alerts_expected_days": 3,
  "at": "08:00",
  "timezone": "America/Chicago"
}
```

An unknown or wrong setting stops the command with the name of the setting. Without `timezone` the instance's own is used.

## The daily run

The timer asks every fifteen minutes, and once after the machine was off, whether the run for the newest `at` has happened. So a missed run is made up for once, and several missed days are one run. Two triggers at the same moment start one run: the claim is in the database. A run that breaks off is taken over after 15 minutes, and one day is tried three times at most.

On a day when the clocks skip `at`, it runs an hour later. When the clocks repeat it, the first one counts.

## Job alerts

1. In LinkedIn or Indeed, turn on e-mail alerts for your searches.
2. In your mail provider, let a filter put those messages into a folder of their own.
3. Synchronize only that folder to this machine as a Maildir, with a tool such as `mbsync` or `offlineimap` that you set up and schedule yourself. WoMA never sees the account or its password.
4. Put the full path into `alerts_folder`.

Saving messages into the folder by hand works too. Each message is read once, by its content. Links are not followed, trackers are dropped, anything but a regular file is passed over, and nothing a message says is taken as an instruction.

The source says **Nothing arrives** when no message came for `alerts_expected_days`, and **Not there** when the folder is gone. Then check the synchronizer, not WoMA.

## What the words mean

| Word | Meaning |
|---|---|
| new | Saved as a lead |
| changed | Its text is different. Earlier decisions on it have to be made again |
| no longer listed | The whole board was read and it was not there. Not proof that it is closed, but decisions have to be made again |
| without their text | Only an address is known, or the posting could not be read. Open it and paste the text, or leave it |
| not compared, read only in part | The board answered with listings that could not be read or have no title, came without their description (a footer or a list of terms is none) or gave the address of another posting. Your text and your decisions stay as they are until the whole board can be read |
| links that name no job clearly | An address without a job number, or with two different ones. Nothing is guessed from it |
| could not be read | The source did not answer, or not in a form that can be read. Nothing is concluded, no decision changes and the other sources are read all the same |

A posting is the same one when its board, region, employer name on the board and number are the same, never because of its title. For LinkedIn, Indeed and Hacker News it is the job number. Leads and the application history use the same rule, so an application marks that one posting and no other with the same number elsewhere. If you recorded only the provider and the number, without an address, every board counts.

One you added by hand is joined, whichever came first, and keeps your text until the source says something new.

## Privacy

Requests go to four public interfaces: Greenhouse, Lever, Ashby and Hacker News. They carry no name, account, cookie or profile fact, though these sites see your network address and which boards are read. Redirects are refused. Passwords, tokens and codes are cut from texts and addresses before saving. Whole boards are not kept, only counts and the postings that became leads.

## Stopping and recovering

- `touch ~/.local/share/woma/STOP` (or `WMA_STOP=1`, or a file at `WMA_STOP_FILE`) stops a run before its next request and before anything more is saved. Remove it, and the day's run is made up for.
- A backup pauses discovery the same way.
- `pnpm personal:discover timer --remove` ends the schedule.
- To go back to the earlier code, remove the timer first. The four `discovery_*` tables can stay; the earlier code does not use them, and the leads that were found remain ordinary leads.

| Message | What to do |
|---|---|
| `there is no personal instance yet` | `pnpm personal:up` |
| `another run is still going` | Nothing. If it broke off, it is taken over within 15 minutes |
| `this run failed too often` | See `status`, then `run` once the cause is gone |
| `config/discovery.json: …` | Correct the setting that is named |

## Not covered

Employers' own career pages, other boards, and the text of LinkedIn and Indeed jobs. Everything here was tested with made-up sources only; the live interfaces have not been tried from this command.
