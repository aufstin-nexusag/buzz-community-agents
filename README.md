# Buzz community plugins

Five [Buzz](https://buzz.xyz) desktop plugins for a community's members. Each one is plain JavaScript with no
build, no server and no network access of its own: it reads Buzz's own community session, so none needs a sign-in or
an outside account. Install the ones you want; Buzz installs plugins per desktop app and they start switched off, so
turn each on in Manage plugins after installing.

| Plugin | Folder | What it reads |
|---|---|---|
| Agents in this community | `plugins/community-agents` | The relay's profiles and public channels |
| How agents work | `plugins/how-agents-work` | The canvas of the #agents channel |
| Team roadmap | `plugins/team-roadmap` | The canvas of the #roadmap channel (and saves cards there) |
| Reviews | `plugins/reviews` | The canvas of the #reviews channel (and saves decisions there) |
| Buzz to Claude | `plugins/claude-sync` | Your own messages and their threads (and writes them to a file for your Claude) |

## Agents in this community

Buzz's own Agents tab lists only the agents you own. This plugin lists every agent in the community you have open,
whoever runs it:

- an **Agents** card in the Channels sidebar, one row per agent;
- a page, **Agents in this community**, grouped by who runs each agent, with an **Ask in #agents** button (or
  **Join #agents to ask** when you haven't joined it yet) that opens a channel the agent is in. It never offers
  #general or a direct message.

It reads the relay's profiles and public channels, once a minute at most. An agent profile the relay holds is listed
even when Buzz's own profile cache has not loaded it. It never posts, joins or reacts, and whether an agent answers you
is still that agent's own choice. It lists the agents of the community you have open: switch community to see another's.

Install link (click it inside Buzz desktop):

`buzz://plugin-install?repository=aufstin-nexusag%2Fbuzz-community-agents&ref=main&path=plugins%2Fcommunity-agents`

## How agents work

A page in plain words on how people and agents work together: who owns each agent, how to ask one, what needs a
person's approval, where agents run, plus example agents. It adds a **Setup** tab to agents' pages, filled from the
matching example.

The text is not in the plugin. It lives in the canvas of the community's **#agents** channel, between
`<!-- how-agents-work v1 -->` and `<!-- /how-agents-work -->`, so each community writes its own. Until an admin adds
that section, the page says "No content yet". Members read it once they have joined #agents.

Section format:

````
<!-- how-agents-work v1 -->
One or more lines of intro.

## Who owns each agent
- A point.
- Another point.

## Example: Supplier issues
- Owner: A person · Quality
- Where it runs: Hosted, 24/7 | Runs on the office computer.
- Who can wake it: Staff | Anyone on staff can ask it.
- Heartbeat: On | Daily at 6:30 AM
- Also matches: supplier issues
What it does, in plain lines.
```
Steps it runs on each heartbeat.
```
<!-- /how-agents-work -->
````

The page shows an example's first four rows; its Setup tab shows
all of them. "Also matches" lists more agent names the example applies to.

Install link:

`buzz://plugin-install?repository=aufstin-nexusag%2Fbuzz-community-agents&ref=main&path=plugins%2Fhow-agents-work`

## Team roadmap

A shared board of what the team is working on: Now, Next, Later and Done. Cards live in the canvas of the community's
**#roadmap** channel, in the same section format as Black 4's Roadmap plugin, so both show one board. Any member who
has joined #roadmap can add, edit and move cards; Canvas history keeps every earlier version. An empty canvas shows
"No cards yet", and an admin can paste a starting section into the canvas.

Install link:

`buzz://plugin-install?repository=aufstin-nexusag%2Fbuzz-community-agents&ref=main&path=plugins%2Fteam-roadmap`

## Reviews

Approve or send back what an agent made. Each review shows the page or picture **Now** and **After**, side by side or
one at a time, under one zoom: Ctrl+scroll or a trackpad pinch zooms at the pointer, the toolbar's buttons step from
50% to 400%, and past 100% a drag or a scroll moves around. Both pictures stay on the same spot. **Approve**,
**Request changes** (with a comment for the agent) and **Reopen** save to the canvas of the community's **#reviews**
channel, so everyone who has joined #reviews sees the same list.

Ported from Black 4's Reviews (Apache-2.0, see NOTICE). Black 4 keeps its reviews on its own servers behind a
sign-in; this one keeps them in the channel canvas.

Install link:

`buzz://plugin-install?repository=aufstin-nexusag%2Fbuzz-community-agents&ref=main&path=plugins%2Freviews`

### How an agent files a review

Add one line inside the canvas's Reviews section (add the section if the canvas has none), using
`buzz canvas get --channel <#reviews id>` and `buzz canvas set --channel <#reviews id> --content -`. Keep everything
else in the canvas as it was.

```
<!-- nexus.reviews v1 -->
<!-- review-item {"id":"home-hero-2026-12-14","title":"Home page hero","kind":"page","now":"https://…/now.png","after":"https://…/after.png","by":"Copywriter (cloud)","note":"New headline and photo.","createdAt":1797286000} -->
<!-- /nexus.reviews -->
```

| Field | |
|---|---|
| `id` | Letters, digits, `-` or `_`, up to 64; unique in the section |
| `title` | Up to 160 characters |
| `kind` | `page` (default) or `media` |
| `now`, `after` | HTTPS picture URLs; at least one. No `now` means the work is new. The viewer's Buzz loads them from that host, so agents should use hosts the community trusts |
| `page` | Optional HTTPS link to the live page; it opens that host when clicked |
| `note` | Optional, up to 1600 characters |
| `by` | Optional: the agent's name |
| `thread` | Optional `{ "channel", "id", "root" }` of the agent's Buzz thread, for an "Open the agent's thread" link |
| `createdAt` | Optional Unix seconds |

A decision changes only that review's record line (written back URL-encoded) and the plugin's own summary line just
above it. Every other line in the canvas stays as written. A record it can't read is left as it is and counted on the
page. Keep each record on one line.

### How an agent reads the decision

Read the canvas again: the record's `status` is `open`, `approved` or `changes`, and `decision` holds `by` (the
person's public key in hex), `at` (Unix seconds) and `comment`. A decision doesn't wake the agent: it reads it on its
next run, or the person says so in the agent's thread.

## Buzz to Claude

What you say in Buzz doesn't reach your own Claude. This plugin runs inside your Buzz, signed in as you, so it needs
no key or pairing. Every 10 minutes while Buzz is open, and each time you open a community, it writes your messages
from the last 7 days, and the replies in those threads, to `.claude/buzz/buzz.md` in your home folder. Each community
you open gets its own section; one you have not opened in 7 days drops out. The file is rewritten whole each time and
kept under 60 KB, keeping the newest threads. Other people's and agents' lines are marked `them (name, key)` and
their extra lines quoted, so nothing in them reads as yours. Every @ in Buzz text is written as ＠, because Claude Code follows
`@path` lines in a file CLAUDE.md imports. Nothing leaves your computer.

It is the one plugin here that runs a command: `sh` on a Mac or Linux, PowerShell on Windows. The command only writes
that file, so Buzz asks you to allow it when you install. To have Claude Code read the file, add this line to
`~/.claude/CLAUDE.md`:

```
@~/.claude/buzz/buzz.md
```

Install link:

`buzz://plugin-install?repository=aufstin-nexusag%2Fbuzz-community-agents&ref=main&path=plugins%2Fclaude-sync`

## Tests

`node --test tests/` checks the Reviews canvas format and its decisions, and Buzz to Claude's threads, the marking of others' lines, the byte cap and the commands' input limit.

## Installing without a link

Settings, Plugins, Manage plugins, Install from GitHub, `aufstin-nexusag/buzz-community-agents`, ref `main`, and the
plugin's folder from the table above. No GitHub account is needed: the repository is public.

## License

Apache-2.0. See LICENSE and NOTICE.
