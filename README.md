# Buzz community plugins

Three [Buzz](https://buzz.xyz) desktop plugins for a community's members. Each one is plain JavaScript with no
build, no server and no network access of its own: it reads Buzz's own community session. Install the ones you want;
Buzz installs plugins per desktop app and they start switched off, so turn each on in Manage plugins after installing.

| Plugin | Folder | What it reads |
|---|---|---|
| Agents in this community | `plugins/community-agents` | The relay's profiles and public channels |
| How agents work | `plugins/how-agents-work` | The canvas of the #agents channel |
| Team roadmap | `plugins/team-roadmap` | The canvas of the #roadmap channel (and saves cards there) |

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

## Installing without a link

Settings, Plugins, Manage plugins, Install from GitHub, `aufstin-nexusag/buzz-community-agents`, ref `main`, and the
plugin's folder from the table above. No GitHub account is needed: the repository is public.

## License

Apache-2.0. See LICENSE and NOTICE.
