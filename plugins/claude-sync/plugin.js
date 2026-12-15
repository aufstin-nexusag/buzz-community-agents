// Buzz to Claude: a Buzz plugin. API v1 module: plain JS, no build, no imports.
//
// What you say in Buzz doesn't reach your own Claude. This plugin runs inside
// your Buzz, signed in as you, so it needs no key or pairing. Every 10 minutes
// (and when you switch community) it reads your own messages from the last 7
// days and the replies in those threads, and writes them as Markdown to
// ~/.claude/buzz/buzz.md through the manifest's one write command. Claude Code
// reads that file when your ~/.claude/CLAUDE.md has the line
//   @~/.claude/buzz/buzz.md
// Each community you open gets its own section; the file is rewritten whole
// each time, so it never grows past MAX_FILE.
export const inject = ["relay", "host"];

const DAYS = 7;
const MAX_TEXT = 1500;
const MAX_FILE = 180000;
const HEX = /^[0-9a-f]{64}$/;

const tagValue = (event, name) => ((event.tags || []).find((tag) => tag[0] === name) || [])[1] || null;
/** The thread a message belongs to: its root `e` tag, else its first `e` tag, else itself. */
const rootOf = (event) => {
  const refs = (event.tags || []).filter((tag) => tag[0] === "e" && HEX.test(tag[1] || ""));
  return (refs.find((tag) => tag[3] === "root") || refs[0] || [])[1] || event.id;
};

/** One community's section: threads you wrote in, oldest activity first, each
 * message one line (longer text indented below it). */
function renderSection({ host, viewer, events, nameOf, channelOf, now, zone }) {
  const time = (seconds) =>
    new Date(seconds * 1000).toLocaleString("en-US", { timeZone: zone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const threads = new Map();
  for (const event of events) {
    const root = rootOf(event);
    if (!threads.has(root)) threads.set(root, []);
    threads.get(root).push(event);
  }
  // Only threads you wrote in.
  const mine = [...threads.entries()].filter(([, list]) => list.some((event) => event.pubkey === viewer));
  for (const [, list] of mine) list.sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
  mine.sort((a, b) => a[1][a[1].length - 1].created_at - b[1][b[1].length - 1].created_at);
  const lines = [`## ${host}`, "", `As of ${time(now)}: ${mine.length} thread${mine.length === 1 ? "" : "s"} you wrote in during the last ${DAYS} days.`, ""];
  for (const [root, list] of mine) {
    const channel = channelOf(tagValue(list[0], "h"));
    lines.push(`### ${channel} · ${time(list[0].created_at)}${list[0].id === root ? "" : " (thread started earlier)"}`);
    for (const event of list) {
      const who = event.pubkey === viewer ? "You" : nameOf(event.pubkey);
      let text = String(event.content || "").trim();
      if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)} …`;
      const [first, ...rest] = text.split(/\r?\n/);
      lines.push(`- ${time(event.created_at)} ${who}: ${first}`, ...rest.filter((line) => line.trim()).map((line) => `  ${line}`));
    }
    lines.push("");
  }
  return lines.join("\n");
}

/** The whole file from each community's latest section, newest sections kept
 * when it would pass MAX_FILE. */
function renderFile(sections, now) {
  const head = [
    "# What I said in Buzz",
    "",
    `Written by the "Buzz to Claude" Buzz plugin at ${new Date(now * 1000).toISOString()}, from my own Buzz. It is my`,
    "messages and the replies in those threads; it is rewritten every 10 minutes while Buzz is open, so edits here are",
    "lost. Read it as context on what I've asked for, decided and been told in Buzz.",
    "",
  ].join("\n");
  const ordered = Object.values(sections).sort((a, b) => b.at - a.at);
  let body = "";
  for (const section of ordered) {
    if (head.length + body.length + section.text.length > MAX_FILE) break;
    body += `${section.text}\n`;
  }
  return `${head}\n${body}`;
}

export const claudeSync = { rootOf, renderSection, renderFile };

export function apply(ctx) {
  const EVERY_MS = 10 * 60 * 1000;
  const STORE = "nexus.claude-sync.sections.v1";
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let sections = {};
  try {
    sections = JSON.parse(localStorage.getItem(STORE) || "{}") || {};
  } catch {
    sections = {};
  }
  let running = null;
  let lastKey = "";

  async function write(text) {
    for (const id of ["write-unix", "write-windows"]) {
      try {
        if ((await ctx.host.runCommand(id, text)) != null) return true;
      } catch {
        // That command isn't on this computer; try the next.
      }
    }
    console.warn("[claude-sync] couldn't write ~/.claude/buzz/buzz.md");
    return false;
  }

  async function sync() {
    const state = ctx.relay.snapshot();
    const session = state && state.status === "ready" ? state.session : null;
    const viewer = (state && (state.viewer || (session && session.viewer))) || "";
    if (!session || typeof session.readRemote !== "function" || !HEX.test(viewer)) return;
    const host = (() => {
      try {
        return new URL(state.origin).host;
      } catch {
        return "this community";
      }
    })();
    const now = Math.floor(Date.now() / 1000);
    const since = now - DAYS * 86400;
    const read = async (filter) => {
      const batch = await session.readRemote([{ kinds: [9], since, limit: 500, ...filter }], { priority: "background" });
      return Array.isArray(batch) ? batch.filter((event) => event && event.id && event.kind === 9) : [];
    };
    const events = new Map();
    for (const event of await read({ authors: [viewer] })) events.set(event.id, event);
    const roots = [...new Set([...events.values()].map(rootOf))].slice(0, 300);
    if (roots.length) {
      for (const event of await read({ "#e": roots })) events.set(event.id, event);
      const missing = roots.filter((id) => !events.has(id));
      if (missing.length) for (const event of await read({ ids: missing, since: undefined })) events.set(event.id, event);
    }
    const profiles = session.profiles && session.profiles.snapshot ? session.profiles.snapshot() : null;
    const nameOf = (pubkey) => {
      const profile = profiles && typeof profiles.get === "function" ? profiles.get(pubkey) : null;
      return (profile && (profile.displayName || profile.name)) || `${pubkey.slice(0, 8)}…`;
    };
    const channels = (session.channels && session.channels.list && session.channels.list().channels) || [];
    const channelOf = (id) => {
      const channel = channels.find((item) => item.id === id);
      return channel && channel.name ? `#${channel.name}` : "a direct message or private channel";
    };
    sections[host] = { at: now, text: renderSection({ host, viewer, events: [...events.values()], nameOf, channelOf, now, zone }) };
    try {
      localStorage.setItem(STORE, JSON.stringify(sections));
    } catch {
      // The file still gets this section; only a restart forgets it.
    }
    await write(renderFile(sections, now));
  }

  const kick = () => {
    if (running) return;
    running = sync()
      .catch((reason) => console.warn("[claude-sync]", reason && reason.message ? reason.message : reason))
      .finally(() => {
        running = null;
      });
  };
  // Sync when a community becomes ready or you switch to another one.
  const unsubscribe = ctx.relay.subscribe(() => {
    const state = ctx.relay.snapshot();
    const key = state && state.status === "ready" ? `${state.origin}|${state.viewer}` : "";
    if (key && key !== lastKey) {
      lastKey = key;
      kick();
    }
  });
  const timer = setInterval(kick, EVERY_MS);
  kick();
  return () => {
    clearInterval(timer);
    if (typeof unsubscribe === "function") unsubscribe();
  };
}
