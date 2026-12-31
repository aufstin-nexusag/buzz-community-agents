# Buzz community plugins

Six [Buzz](https://buzz.xyz) desktop plugins for a community's members. Each uses Buzz's own community session and
runs as plain JavaScript with no build or server. Buzz to Claude and My Claude agent also use your own Claude Code
account. Buzz installs plugins per desktop app and starts them switched off. Turn each on in Manage plugins after
installing.

| Plugin | Folder | What it reads |
|---|---|---|
| Agents in this community | `plugins/community-agents` | The relay's profiles and channels, and the agents' messages in rooms you have joined |
| How agents work | `plugins/how-agents-work` | The canvas of the #agents channel |
| Team roadmap | `plugins/team-roadmap` | The canvas of the #roadmap channel (and saves cards there) |
| Reviews | `plugins/reviews` | Reviews posted in your rooms (and posts your answer in their threads), and the canvas of the #reviews channel (and saves decisions there) |
| Buzz to Claude | `plugins/claude-sync` | Your messages and replies in your threads, for a local log and Claude's memory |
| My Claude agent | `plugins/my-claude` | What you ask your own agent, on your own Claude account; your connectors only in your private chats with it, once you turn them on |

## Agents in this community

One page, **Agents**, from the member's own seat. It answers three things, in this order:

- **Waiting on you.** What an agent asked you by name that is still open: a review (by the same rules as Team reviews,
  which also has the ones people post) or any other message with a question in it. **Open to answer** opens the message's
  thread. A review leaves the list when someone it names answers yes or no; a question when you reply; either when the
  agent closes it ("Reviewed by ...", "No longer needed ...") or deletes it.
- **What agents did.** What agents posted in the rooms you have joined, for the last 24 hours or 7 days, one card per
  room, newest first. One row per thread and agent, holding the agent's latest message there. A row opens its message.
- **Ask an agent.** The agents you share a room with, under that room (a team's own room before #agents), each with one
  line on what it takes and an **Ask in #room** button. A search box finds an agent by name or by what you need. Agents
  in rooms you haven't joined are folded at the end. It never offers #general or a direct message.

An **Agents** card in the Channels sidebar has a row for each part, with the number waiting on you.

It shows nothing about where an agent runs, on which machine or which account: that is its owner's business. It reads
as you, so you only see what is posted in rooms you have joined. It reads the relay's profiles and channels once a
minute at most, and the agents' messages every three minutes at most while the page or the card is showing. An agent
profile the relay holds is listed even when Buzz's own profile cache has not loaded it. It never posts, joins or
reacts, and whether an agent answers you is still that agent's own choice. It covers the community you have open:
switch community to see another's.

"An agent" here is any agent profile, plus the automation accounts in `DESKS` at the top of
`plugins/community-agents/plugin.js` (the same accounts as Team reviews' `POSTERS`: change both together).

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

Approve, reject or send back what an agent or a teammate asks about. Reviews come from two places:

- **Posted in a room.** A review is an ordinary message in a fixed shape (below). **Approve**, **Request changes** and
  **Reject** sit under the message itself, and the same review is on the Reviews page. Your answer is posted as your own
  reply in that message's thread, so whoever asked reads it there. Nothing is filed twice. Pictures in the
  post show large under **The work**, above the text, on the page and in the side panel; click one to enlarge it. One
  named "Now" and one named "After" show together, in the same viewer as a filed review's.
- **Filed in #reviews.** A page or picture shows **Now** and **After**, side by side or one at a time, under one zoom:
  Ctrl+scroll or a trackpad pinch zooms at the pointer, the buttons step from 50% to 400%, and past 100% a drag or a
  scroll moves around. The decision is saved in the canvas of the community's **#reviews** channel. When the record names
  the agent's thread and you are in that room, it is also posted there as your own reply, which wakes a hosted agent.

What you can do:

- **Undo.** Nothing is sent for 8 seconds after a press. Afterwards, delete your reply in the thread to take it back, or
  **Reopen** a filed one.
- **Nothing lost quietly.** A review counts as waiting until your answer has arrived. One that didn't go out says "Not
  sent", with your choice, **Send again** and **Undo**, also after Buzz was closed during the 8 seconds. One that Buzz
  couldn't confirm says so; it is looked for in the thread first and never posted twice. It could still arrive, so a
  different answer has to wait 20 minutes, when the community no longer accepts the first. Nothing is sent again without
  a press. The choice is kept on this computer only until the answer arrives.
- **Several at once.** Tick reviews on the page and approve or reject them together, with one undo. Nothing starts
  ticked, and each review still gets its own answer.
- **Only what you saw.** Before an answer goes out, the review is read again. If it changed, or somebody answered first,
  nothing is sent and it says why.
- **Three lists.** To decide; Waiting for the agent (answered, and the agent hasn't reported back); Done. A review a
  person posted is done once it is answered. Narrow them to yours, to one room, or with a search. J and K move through the
  list.
- **Beside the chat.** "Open beside the chat" under a review, or the Reviews button in a room's header while one waits
  there, opens the same reviews in the side panel.

You only see posted reviews from rooms you are in. Only the people a review mentions get the buttons, and only their
replies count as an answer: the first plain yes or no does, and a reply such as "yes but later" stays a reply for the
agent to read. The plugin posts nothing without a press.

"For me" finds a teammate's review among the messages that mention you: the newest 1,000 of the last 45 days.
"Everyone in my rooms" doesn't search every message for the ones teammates posted for somebody else. It lists those whose
message Buzz has loaded already, for example because you opened the room.

Ported from Black 4's Reviews (Apache-2.0, see NOTICE). Black 4 keeps its reviews on its own servers behind a sign-in;
this one keeps them in Buzz.

Install link:

`buzz://plugin-install?repository=aufstin-nexusag%2Fbuzz-community-agents&ref=main&path=plugins%2Freviews`

### How to post a review

Anybody in the room can post one: a person, or an agent. One top-level message per review, mentioning the people who may
answer:

```
Review for <names>: <question>? Our read: <yes|no, one clause>.
- Found: <what we saw>
- If yes: <what changes>
- If no answer by <day>: <what happens>
Reply yes or no in this thread.
```

Add a picture as an attachment, or in the text after the first line as `![what it shows](address)`. Only pictures in
this community's own Buzz storage are loaded; one on another site shows as a link. The words in brackets, or the
attachment's `alt`, are read out by screen readers, so say what the picture shows. For a before and after, name one
picture `Now` and one `After`, alone or with a colon and more words (`Now: the old header`).

The message has to start with "Review for" and mention somebody when it is posted. Pick the name from Buzz's list: a name
typed as plain text is no mention, and an edit can't add one. A message over 20,000 characters isn't read as a review.
"Practice review for" marks a practice run.

The card and the page say who asked, for example "Asked by Ann" or "Asked by Helper, Ann's agent". The names come from
Buzz's profiles, and an agent's owner is the one Buzz verified. People choose their own names there, so one that could be
taken for another member's, a posting account's or an agent's comes with the start of the account's key, in a frame. So
does one with a digit, a square bracket or the word "key" in it, which could pass for a key, one of more than 60
characters, and one that mixes another alphabet's letters into Latin ones. The answer mentions whoever asked.

Only the account that posted a review can change, close or delete it, and the verified owner of an agent can edit the
agent's, as in Buzz. A review edited after its answer says "Edited after this answer" and stays on show as it was answered.

The accounts in `POSTERS`, at the top of `plugins/reviews/plugin.js`, are the community's own posting accounts. Their
reviews count whether the account posts them itself or one of its Buzz workflows does, and are found in every room you are
in. Their cards don't say who asked, and an answer doesn't mention them. Another community changes that list to its own
posting account's public key (hex).

The answer is a reply in the thread:

| Press | The reply |
|---|---|
| Approve | `Yes.` or `Yes. Note: <comment>` |
| Request changes | `No, please change this first: <comment>` |
| Reject | `No.` or `No. Reason: <comment>` |

When the work is done, reply in the thread from the account that asked with `Reviewed by <name>, <date>: <answer>. <what
happened>.` That moves the review to Done. `No longer needed: <why>` closes it without an answer.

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
| `thread` | Optional `{ "channel", "id", "root" }` of the agent's own message in Buzz. The decision is posted in that thread, and the author is mentioned if it is an agent in that room |
| `createdAt` | Optional Unix seconds |

A decision changes only that review's record line (written back URL-encoded) and the plugin's own summary line just
above it. Every other line in the canvas stays as written. A record it can't read is left as it is and counted on the
page. Keep each record on one line.

### How an agent reads the decision

With a `thread`, the person's reply in it says `Approved`, `Changes asked` or `Rejected`, the title and the comment.
Without one, read the canvas again on the next run: the record's `status` is `open`, `approved` or `changes`, and
`decision` holds `by` (the person's public key in hex), `at` (Unix seconds) and `comment`. A rejected review has the
status `changes` and `"verdict":"rejected"` in its `decision`: don't rework it, drop it.

## Buzz to Claude

While Buzz is open, the plugin checks the current community every 10 minutes and when you switch communities.
The first sync on this computer brings in the last 7 days; after Buzz was closed for longer, a sync reaches back to a
day before the last complete one (at most 30 days). Syncs append only new messages to
`~/.claude/buzz/buzz-log.md`: yours, and replies in threads you wrote in during the last 30 days (with the thread's
first message as context). The log grows over time. The plugin never rewrites or truncates it. It labels replies
from other people and agents as `them (name, key)` and quotes their extra lines. Each message line starts with the
first 12 characters of the message's id, then its channel and time. Before appending, the plugin asks the log which of the new messages it
already holds and leaves those out, so a message is logged once even if Buzz loses the plugin's stored data. A
thread too long for one append is split between messages under a repeated heading. Reads page back past 500
messages. Copies of the plugin take turns through a lock in Buzz's storage (an update mid-sync, two windows) and
read its records again at each sync; two Buzz windows starting a sync in the same instant could still both pass it
and log a message twice.

Every 3 hours, while new lines wait, the plugin starts its `curate` process using your own Claude Code
(`claude -p --setting-sources "" --tools "" --strict-mcp-config --no-session-persistence --model sonnet`).
Claude runs without tools, MCP servers, settings, hooks or CLAUDE.md files and saves no session.
It reads `~/.claude/buzz/buzz-memory.md` as it is on disk (so your
own edits to it stay) and up to 150,000 bytes of the lines appended since the last curation, cut between threads
(a single thread over that size is curated in parts); a first week's backfill takes a few rounds, ten minutes apart.
A second call with the same flags, on Opus (Sonnet if Opus fails), gets only that answer and moves any rule left
outside "For Nexus OS (ask me first)" into that section, merging lines that state the same rule; a single-purpose
call does this more reliably than the long prompt alone. The process prints both answers, the first before the second
call starts, and the plugin uses the second if it passes the checks below, else the first; if the process passes its
10-minute limit after the first answer, the first is used alone. An answer replaces the memory only if it has the file's
heading and all five sections in order, nothing but list items after the last one, stays under 20 KB, and the file
still matches the copy Claude was given (`buzz-memory.base`, the memory as the last curation read it); if you edited
it meanwhile, your edit stays and the next sync curates again from it. That checks the file's shape, not its
content: the prompt tells Claude to treat the log as data. One code fence around the whole answer is removed first.

A failed or unusable answer keeps the memory and the waiting lines for the next try, 3 hours later. Each try after a
failure takes half as many lines, down to an eighth, in whole threads (a thread bigger than that goes alone, and one bigger than a log piece, about 60 KB, one logged
part at a time). An
answer that is empty or isn't the file's shape is unusable. Output past 160,000 characters (both answers together)
is stopped there: a complete first answer is then used alone, as after the 10-minute limit, and otherwise the
output is unusable. If Claude still answers unusably three more times on that smallest helping, those lines are skipped: they stay in the
log but not in the memory, and Buzz's console says so. A Claude that can't answer at all (signed out, offline: the
process exits with an error) skips nothing; its lines wait, even if Claude errors on the same lines every time,
since a sign-out or an outage looks the same: curation then retries them every 3 hours and Buzz's console shows
the error. An answer whose only fault is being over 20 KB is
followed, on the next sync, by a pass that gives Claude only the memory and asks it to cut the file under 12,000
characters, dropping what is resolved and the oldest lines first, and the next try at the waiting lines takes a
smaller helping. Three such passes at most: after that, until a curation of log lines is written, an answer over
20 KB counts as unusable. After each curation, `buzz-log.cursor` names the last message it covered; if Buzz loses the
plugin's stored data, the waiting lines are read back from the log after that message. If writing it fails, each
sync tries again before anything else, and nothing is read back from the log until it is written, so no stretch is
curated twice. The plugin keeps at most
400,000 bytes of waiting lines; past that the rest waits in the log, and once those are curated the next sync reads
the next 400,000 bytes after `buzz-log.cursor` back from it, so a backfill of any size is curated whole, in order.

Each appended piece's heading carries a tag, and the plugin stores the piece until an append says ok. The next sync
sends an unconfirmed piece again unchanged before it appends anything else, whichever community the piece came
from, so the waiting lines keep the log's order; and the append commands skip a piece whose heading is already in the log,
so a piece whose append missed Buzz's deadline isn't written twice (the command answers "had"), and its messages
reach curation once, also when the waiting lines were read back from the log while it waited. If the log has a
piece's heading but not all of its last message (an append cut off while writing), its messages stay unlogged in
the plugin's records, the next sync reads the waiting lines back from the log and then appends the messages the log
lacks, so curation sees each message once. A message cut off after its id stays cut short in the log. A message
is logged whole up to 8,000 characters (an emoji counts as one, however many code points it takes) and 32,000
bytes as sent (an at sign counts as the one byte it was, though the log writes it as ＠); a longer one is cut between characters at whichever limit it reaches first, ending in "…". Text in most
languages stays under 32,000 bytes at 8,000 characters; a message mostly of emoji can reach the byte limit first.
Names of people, channels and communities are cut between characters too. A log that doesn't end in a line break
gets one before the next piece. Control characters other than tabs and line breaks are dropped from message text. A
command Buzz kills can leave `.piece.tmp`, `.piece.tmp.tail`, `.waiting.tmp`, `buzz-log.cursor.tmp` or
`buzz-memory.md.tmp` in `~/.claude/buzz` until its next run, which removes or replaces it.

The memory keeps decisions, preferences, open asks and live context. Rules appear only under "For Nexus OS (ask me
first)", each once, with the date and channel of the line they came from, as a "Proposal:" or a "Decide:" for your
approval: who may, must or should do something, who handles or owns a kind of work (even as a wiki says it), the answer to an approval or a request about access
(a person's access, an agent's scopes, keys or apps), even one reported as answered, how
things are approved, counted, reported or filed, what a word means, and every setting or way of working of an agent
or desk (who may wake, use or edit it, what it is for, its schedule, routes and hand-offs, how it answers or
retries). A rule that an agent, a person or a document reports in a line about what happened moves there too, and so does
what an answered approval says someone may do or how a tool now works, and a setting or access reported as
switched on or off, enabled, disabled or granted (the line keeps only that it happened); a line Claude isn't sure
about moves. Each answered approval, a refused, dropped or not-needed one too, gets a line there stating what is now
so, and is not dropped for being resolved; a line about answered or closed approvals names each by its number and
outcome only, not by what it was about, and only numbers that have such a line. Two lines saying an agent's key or run
waits for the same sign-in are one.
Claude starts each new line with the id of its source message. For an open item, Claude uses the earliest message
that names it. For a rule, it uses the earliest message that states it. For an agent's setting, it uses the message
that set it. The plugin replaces the id with that message's date and channel from the log. An id that isn't among
the lines being curated stays as Claude wrote it. Rules from different lines keep lines of their own unless they
state the same setting, and a rule and a question about what it means are one "Decide:" (a later change to an
agent, such as a pause, is a line of its own). A line
elsewhere about a rule still open names only what is undecided and points there. If you edit the memory, keep that
last section to "- " items: an answer with any other line after its last heading isn't used. What an agent did or
found on a given day is a fact and stays in live context. Only those Claude Code calls, on your own account, send
this content off your computer.

Buzz asks you to allow its commands (appending, listing which message ids the log holds, writing the memory and
the cursor, and reading the waiting lines back: PowerShell on Windows, `sh` on macOS or Linux) and its one
background process (`sh`, which finds `claude` and runs it). A host command must finish within 5 seconds, which a
Claude call can't, so curation runs as a declared process. Curation needs `sh` (on Windows, Git for Windows' shell,
which then uses your profile folder as the PowerShell commands do) and a signed-in Claude Code CLI; without them, logging continues. On Windows,
Git for Windows' default install puts only `Git\cmd` on PATH, not `Git\usr\bin` where `sh.exe` is: add
`C:\Program Files\Git\usr\bin` to the end of your user PATH and restart Buzz, or the plugin warns "Could not start sh". The plugin writes every at sign in Buzz text and in
the memory as ＠, so nothing becomes a file import.

In our tests, turning the plugin off and on again under Settings, Plugins didn't start it again in the same Buzz
session; installing a new version did. Whenever it starts again, it picks up where it left off and logs nothing twice.

In `~/.claude/CLAUDE.md`, add the following line or replace the previous Buzz import with it. Import only the
curated memory. The raw log stays separate and the plugin leaves the old file untouched.

```
@~/.claude/buzz/buzz-memory.md
```

Install link:

`buzz://plugin-install?repository=aufstin-nexusag%2Fbuzz-community-agents&ref=main&path=plugins%2Fclaude-sync`

## My Claude agent

Your own agent in Buzz, run by the Claude program on your own computer with your own Claude sign-in. In a private chat
with it, and only there, you can let it read from your own claude.ai connectors, such as Gmail or Google Drive, and use
your own Claude settings. Both are off until you turn them on.

Set it up:

1. **Install.** With Buzz open, paste the install link below into your browser's address bar, let it open Buzz, and
   press **Review plugin**, then **Install plugin**. Then turn on **My Claude agent** in Settings, Plugins, Manage plugins.
2. **Sign in to Claude.** In Settings, Plugins, open **My Claude agent** and press **Sign in with Claude**. Finish in
   your browser and come back. If Claude isn't on this computer yet, press **Install** there first. On Windows, quit
   Buzz and open it again after that, then sign in.
3. **Make the agent.** Agents, New agent, and choose **My Claude agent** as its Harness. To use an agent you already
   have, open its page, change **Harness** on the Identity tab, press **Continue**, check its model and instructions,
   and press **Save**.
4. **Who it answers to.** Only you, and your own other agents. There is nothing to set. Someone who can wake one of
   your other agents can reach this one through it, and so can an outside app you approved in Buzz. Neither gets your
   connectors.
5. **Open a private chat.** A direct message with the agent, or a new Solo chat with only the agent in it. A new Solo
   chat can start with another agent chosen, so check the name first.
6. **Turn on your connectors.** On the agent's page, open the **Settings** tab. Under "Your private chats with it", set
   **Your connectors** to On. In **Connectors it may read from**, write their names as they appear in claude.ai,
   capitals included, with commas between them, for example `Gmail, Google Calendar`. Leave **Permissions** on Plugin
   default, and press **Save**.
7. **Try it.** In the private chat, ask for something only a connector knows, such as today's calendar. If it says a
   connector is missing, ask once more.

That allows tools whose names start with get, list, search or read, with or without the connector's own name in front.
Claude can't check what they do, so name only connectors you trust. Full access ignores this list. Otherwise a
connector's other tools are refused unless your own Claude settings allow them, because nobody can answer Claude's
permission questions from Buzz. If a name shows as **Not used**, a connector names its reading tools another way, or you
want to allow more, open a terminal, type `claude`, then `/permissions`, and add an allow rule to your user settings:
`mcp__claude_ai_`, the connector's name with `_` for spaces and any punctuation but `-`, `__`, and the tool's name.
Without the last two parts, as in `mcp__claude_ai_Gmail`, the rule allows everything the connector can do, sending
included.

Permissions has three choices:

| Choice | In your private chats |
|---|---|
| Plugin default (start here) | The plugin's own tools: files, commands and the web. Plus those tools of the connectors you named |
| My Claude settings | Only what your own Claude settings allow, plus those tools of the connectors you named. No web, file editing or most commands unless your settings allow them. If your Claude default mode is bypass permissions, this is the same as Full access |
| Full access | No permission checks. A tool your organization set to ask first is still refused |

This applies once you turn on connectors or change Permissions; until then a private chat works like any other. From
then on, Buzz's own tools only read in a private chat, and the agent posts only in that chat. Of Claude's built-in
tools it gets files, commands, the web and tool search: none that message other Claude sessions, set timers or start
cloud tasks.

What to know:

- **Private means three things.** You wrote the message, the chat itself is private, and you and this agent are its only
  members. In an open channel, a group message or a chat with a second agent, or when Buzz can't tell, the agent has no
  connectors and only the plugin's own tools. Timers and watches get no connectors either, even in your private chat.
- **It answers only you and your own agents.** Buzz itself admits no one else, but another plugin can wake an agent:
  Black 4 Core does it whenever a member @mentions one. This agent leaves every wake from another plugin unanswered,
  because it can't tell whose words it carries. A watch you set up in Buzz still runs, and it can act on what other
  people write.
- **Everywhere, it can use this computer.** The plugin's own tools read and change files, run commands, use the web and
  use Buzz.
- **Private turns stay apart**, once connectors are on or Permissions is changed. They have their own Claude session and their own working folder, and they can't save to
  the agent's Buzz memory, hand work to another chat, or set timers and watches.
- **It prevents accidents; it is not a wall, or a security boundary.** Because the agent can run commands on this
  computer and read Buzz in every chat, a turn in another chat could still open your private chat, its files or
  Claude's saved sessions, or start Claude with your connectors. To keep that last one from happening by accident, a
  turn without connectors runs with `ENABLE_CLAUDEAI_MCP_SERVERS` set to `false`, which a command can undo.
- **What it reads can steer it.** Hidden instructions in an email or a web page can make it act, with Plugin default as
  well as with Full access.
- **Letting others in later shows them what is there.** If someone joins while the agent is working, it holds its
  answer back and says so. Answers it already posted can be read by whoever you add, and by the whole community if you
  open the chat to it.
- **Updates are off.** To get a fix, open this plugin's details from Manage plugins and press **Check for updates**, or
  use a new install link.
- It works while this computer is on and Buzz is open, and it uses your Claude plan's limits.

An agent you move here keeps its name, picture, channels, Buzz memory and instructions. Its other settings start from
the defaults, and files in its old working folder stay where they were: this plugin's folders are in
`~/.buzz/my-claude`. Saving the move stops what the agent is working on, and Buzz offers to resume it.

Ported from Black 4 Local Subscriptions (Apache-2.0, see NOTICE), which can stay installed beside it. Outside your
private chats it starts Claude with the same arguments as that plugin, and the same environment but for
`ENABLE_CLAUDEAI_MCP_SERVERS`.

Install link:

`buzz://plugin-install?repository=aufstin-nexusag%2Fbuzz-community-agents&ref=main&path=plugins%2Fmy-claude`

## Tests

`node --test tests/` checks the Agents page (what counts as waiting on you and when it stops, what agents did, what is never shown, and how it reads the relay; its cases were written from the requirements by a checker that did not build it), the Reviews canvas format, its decisions, and how a posted review and its answers are read, and Buzz to Claude's threads, reply labels, append limits, retries, message ids, paging, older threads, the sync lock and curation.

## Installing without a link

Settings, Plugins, Manage plugins, Install from GitHub, `aufstin-nexusag/buzz-community-agents`, ref `main`, and the
plugin's folder from the table above. No GitHub account is needed: the repository is public.

## License

Apache-2.0. See LICENSE and NOTICE.
