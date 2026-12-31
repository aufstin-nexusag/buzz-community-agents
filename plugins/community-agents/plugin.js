// Agents: a Buzz plugin for a community's members (API v1, plain JS, no build, no imports, no network).
//
// One page from the member's own seat, in this order:
//   1. Waiting on you: what an agent asked you by name that is still open.
//   2. What agents did: what agents posted in the rooms you are in.
//   3. Ask an agent: the agents you share a room with, under that room, with a button to ask there.
//
// It reads Buzz's own community session (profiles, channels and the messages of rooms you have joined) as you,
// so it shows nothing you couldn't already read, and it needs no other sign-in or server. It never posts, joins
// or changes anything. Where an agent runs, on which machine or account, is not shown here: that is its owner's
// business, not the team's.
export const inject = ["react", "pages", "navigation", "relay"];

// ---------- Data: what a message is (pure) ----------

const HEX = /^[0-9a-f]{64}$/;
/** The accounts our automations post from. The same list as Team reviews' POSTERS: change both together. */
const DESKS = new Set(["eea93d5cbc9ec6be2a40d178f71c56823400d88d24db789fe562afed29af4af1"]);
const CHANGES = "No, please change this first:";
// What a review is comes from Team reviews, copied whole so the two pages never disagree: its REVIEW_TEXT, what it
// takes for an image and the head of its parsePost (reviewOf, below). Change them there first, then here.
const REVIEW_TEXT = /^[\s*_#>]*(practice )?review for\b/i;
// Tried at one place only, so none of them can look at the same text twice.
const IMAGE_WORDS_END = /\n\s*(?:\n|[-•*]\s|reply yes or no\b)/iy;
const IMAGE_ADDRESS = /\s*<?/y;
const IMAGE_SCHEME = /[a-z][a-z0-9+.-]*:/iy;
const matchAt = (pattern, text, index) => {
  pattern.lastIndex = index;
  return pattern.exec(text);
};
/** The images in a text, `![words](address)`, as { from, to, alt, url }. The words may hold brackets and line breaks, but not a
 * blank line, the next row, another image or the start of a link; where several "](" could end them, the last one does. One
 * pass over the text, however badly it is formed: anybody can post it, and a single pattern takes seconds on a cut-off one. */
function imagesIn(text) {
  const found = [];
  let from = -1; // Where the image being read starts, or -1.
  let end = null; // Its best end so far.
  let done = 0; // Where the last image ended.
  let bracket = -1, line = -1; // The first ")" and the first line break after the address being looked at.
  const next = (mark, known, index) => {
    if (known >= index) return known;
    const at = text.indexOf(mark, index);
    return at < 0 ? Infinity : at;
  };
  const close = () => {
    if (from >= 0 && end) {
      found.push({ from, to: end.to, alt: text.slice(from + 2, end.at), url: matchAt(/[^\s<>)]+/y, text, end.address)[0] });
      done = end.to;
    }
    from = -1;
    end = null;
  };
  for (const { 0: mark, index } of text.matchAll(/!\[|\]\(|\n/g)) {
    if (mark === "![") {
      close();
      if (index >= done) from = index;
    } else if (from < 0) continue;
    else if (mark === "\n") {
      if (matchAt(IMAGE_WORDS_END, text, index)) close();
    } else {
      matchAt(IMAGE_ADDRESS, text, index + 2);
      const address = IMAGE_ADDRESS.lastIndex;
      bracket = next(")", bracket, address);
      line = next("\n", line, address);
      if (bracket < line && /[^\s<>)]/.test(text[address])) end = { at: index, address, to: bracket + 1 };
      if (matchAt(IMAGE_SCHEME, text, address)) close();
    }
  }
  close();
  return found;
}
function withoutImages(text) {
  if (!text.includes("![")) return text;
  let kept = "", at = 0;
  for (const { from, to } of imagesIn(text)) {
    kept += text.slice(at, from);
    at = to;
  }
  return kept + text.slice(at);
}
// For showing a line as plain words: a picture is dropped and a link keeps its label, whatever the address is
// (https, buzz, mailto), with or without a title, with one level of brackets inside the address.
const ADDRESS = "\\(\\s*<?(?:[^()\\s<>]|\\([^()\\s<>]*\\))+>?(?:\\s+(?:\"[^\"\\n]*\"|'[^'\\n]*'))?\\s*\\)";
// A label may hold one level of brackets of its own ("Now: [old] header"), never a loose one: in
// "[TBF] See [the page](address)" only "the page" is the link.
const LABEL = "(?:[^\\[\\]\\n]|\\[[^\\[\\]\\n]*\\])*";
const PICTURE = new RegExp(`!\\[${LABEL}\\]${ADDRESS}`, "g");
const LINK = new RegExp(`\\[(${LABEL})\\]${ADDRESS}`, "g");
// What may end a word after its address, and after the question mark that ends a sentence: any closing bracket, quote
// or emphasis.
const ADDRESS_ENDS = ".,;:!?)]}\"'”’»";
const ASK_ENDS = ")]}>\"'”’»_~!?.,;:";
/** Where the marks that end a word start. Read from its end, so a long row of them is read once. */
function endOf(word, marks) {
  let at = word.length;
  while (at > 0 && marks.includes(word[at - 1])) at -= 1;
  return at;
}
/** Where the address in a word starts ("(see:https://x/a)" has one at its "h"), or -1: at "mailto:", or at the first
 * letter of what stands before a "://". */
function addressIn(word) {
  const mail = word.search(/\bmailto:./i);
  for (let mark = word.indexOf("://"); mark >= 0 && mark + 3 < word.length; mark = word.indexOf("://", mark + 3)) {
    let from = -1;
    for (let at = mark - 1; at >= 0 && /[a-z0-9+.-]/i.test(word[at]); at -= 1) {
      if (/[a-z]/i.test(word[at]) && !/\w/.test(word[at - 1] || "")) from = at;
    }
    if (from >= 0) return mail >= 0 && mail < from ? mail : from;
  }
  return mail;
}
/** A line with its addresses taken out. The sentence's own marks after an address stay: in "(see https://x/a)?" the
 * ")?" does, and so does the "?" of "seen https://x/a?". Only a "?" straight after a slash ("https://x/?", also in
 * "(https://x/?).") is the address's own, an empty query, and goes with it. */
const withoutAddresses = (line) =>
  line.replace(/[^\s<>]+/g, (word) => {
    const from = addressIn(word);
    if (from < 0) return word;
    const found = word.slice(from);
    const end = endOf(found, ADDRESS_ENDS);
    const own = found[end] === "?" && found[end - 1] === "/";
    return `${word.slice(0, from)} ${found.slice(own ? end + 1 : end)}`;
  });
/** Whether a "?" ends a sentence in a line: at the end of a word, outside an address. */
const asks = (line) => line.includes("?") && withoutAddresses(line).split(/\s+/).some((word) => word.slice(endOf(word, ASK_ENDS)).includes("?"));

const tagsOf = (event, name) => (Array.isArray(event.tags) ? event.tags : []).filter((tag) => Array.isArray(tag) && tag[0] === name);
/** The root of the thread a message is in, or undefined for a top-level message. */
function rootOf(event) {
  const e = tagsOf(event, "e");
  const tag = e.find((one) => one[3] === "root") || e.find((one) => one[3] === "reply");
  return tag && HEX.test(tag[1]) ? tag[1] : undefined;
}
/** The account behind a message. The community's relay signs a workflow's message and names its owner. */
function accountOf(event, relayAuthor) {
  const owners = tagsOf(event, "buzz:workflow-owner");
  return relayAuthor && event.pubkey === relayAuthor && owners.length === 1 && HEX.test(owners[0][1]) ? owners[0][1] : event.pubkey;
}
/** The people a message names. A workflow's post carries its owner in a "p" tag marked "owner": a label, not a mention. */
const namedIn = (event) => [
  ...new Set(tagsOf(event, "p").filter((tag) => tag[3] !== "owner").map((tag) => String(tag[1]).toLowerCase()).filter((key) => HEX.test(key))),
];

let segmenter; // made on first use: whole characters as a person sees them (a family emoji, a flag, an accented letter)
function charactersOf(text, most) {
  if (segmenter === undefined) {
    try {
      segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    } catch {
      segmenter = null;
    }
  }
  const found = [];
  for (const part of segmenter ? segmenter.segment(text) : text) {
    if (found.length === most) break;
    found.push(segmenter ? part.segment : part);
  }
  return found;
}
/** `text` in at most `max` characters, ending in "…" when cut. Never splits a character. */
function cut(text, max) {
  if (text.length <= max) return text;
  const chars = charactersOf(text, max + 1); // One more than is kept says whether to cut: a long text isn't read to its end.
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : text;
}
// What a name and a profile's text are cut to where they are read, in UTF-16 units. More than Buzz lets anybody type (100 for
// a person or an agent, 120 characters for a room, 500 for the text), but other programs set names too, of any length.
const NAME_MAX = 250;
const ABOUT_MAX = 5000;
/** `text` in at most `max` units. Unlike `cut`, which counts characters as a person sees them: one of those can hold any
 * number of accents, and comparing two such names takes time with the square of their length. */
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1).replace(/[\ud800-\udbff]$/, "")}…` : text);
/** A message's lines as plain words: no pictures, no emphasis marks, links by their label. A picture is taken out
 * by this file's own reading first (brackets in its address), then by Team reviews' (its words on two lines). */
function linesOf(text) {
  return withoutImages(
    String(text ?? "")
      .replace(/\r/g, "")
      .replace(PICTURE, ""),
  )
    .replace(LINK, "$1")
    .replace(/[*`]+/g, "")
    .replace(/\n\s+/g, "\n") // Blank lines go at once, not one by one.
    .split("\n")
    .map((line) => line.replace(/^[\s_#>]+/, "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
}
const firstLine = (text, max = 170) => cut(linesOf(text)[0] || "", max);

/** A review's parts exactly as Team reviews' parsePost finds them, or null when it would not take the text for one. */
function reviewOf(text) {
  const lines = withoutImages(String(text ?? "").replace(/\r/g, ""))
    .replace(/\*+/g, "")
    .replace(/\n\s+/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^[\s_#>]+/, "").trim())
    .filter(Boolean);
  const head = /^(practice )?review for ([^:]{1,300}):\s*(\S.*)$/i.exec(lines[0] || "");
  const asked = head && /^(.*?\?)(?=\s|$)\s*(?:our read:\s*)?(.*)$/i.exec(head[3]);
  if (!asked) return null;
  const ifYes = lines.slice(1).map((line) => /^(?:[-•]\s*)?if yes\s*:\s*(\S.*)$/i.exec(line)).find(Boolean);
  return { practice: !!head[1], who: head[2].trim(), question: asked[1], ourRead: asked[2], ifYes: ifYes ? ifYes[1] : "" };
}

/** What a message asks, or null when it asks nothing:
 *   a review ("Review for <names>: <question>? ..."), when Team reviews takes it for one: posted as a review
 *   (`first`, the message as first posted) and still reading as one now (`text`); `more` then says what the agent
 *   thinks and what a yes changes, so the question can be weighed before it is opened;
 *   or any other message with a question in it: its first line where a "?" ends a sentence, outside an address. */
function askOf(text, first = text) {
  const review = REVIEW_TEXT.test(String(first ?? "")) ? reviewOf(text) : null;
  if (review) {
    const plain = (words) => linesOf(words)[0] || "";
    const more = [review.ourRead && `Our read: ${plain(review.ourRead)}`, review.ifYes && `If yes: ${plain(review.ifYes)}`].filter(Boolean).join(" ");
    // Reviews are written "Review for <names>: may we ...?": on its own the question starts with a capital.
    const question = (plain(review.question) || review.question).replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
    return { kind: review.practice ? "practice" : "review", who: plain(review.who), text: cut(question, 220), more: cut(more, 260) };
  }
  const line = linesOf(text).find(asks);
  return line ? { kind: "question", text: cut(line, 220), more: "" } : null;
}
/** Whether a reply is plainly an answer to a review, as Team reviews reads it. "yes but later" is not. */
function readAnswer(text) {
  const said = String(text ?? "").trim();
  if (said.toLowerCase().startsWith(CHANGES.toLowerCase())) return true;
  if (/^(?:yes\. note|no\. reason): [\s\S]+$/i.test(said)) return true;
  return /^(yes|yep|yeah|y|no|nope|n)$/.test(said.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, " ").trim());
}
/** The asking account's last word: "Reviewed by <name>, <date>: ..." or "No longer needed: ...". */
const closingOf = (text) => /^(reviewed by|no longer needed)\b/i.test(String(text ?? "").replace(/\*+/g, "").replace(/^[\s_#>]+/, "").trim());

/** Reads a pile of events as threads: what a message says now (after edits, null once deleted) and its replies. */
function threadsOf(events, relayAuthor) {
  const about = new Map();
  for (const event of events) {
    if (!event) continue;
    for (const tag of tagsOf(event, "e")) {
      if (!HEX.test(tag[1] || "")) continue;
      if (!about.has(tag[1])) about.set(tag[1], []);
      about.get(tag[1]).push(event);
    }
  }
  const oldest = (a, b) => a.created_at - b.created_at || String(b.id).localeCompare(String(a.id));
  const desk = (event) => DESKS.has(accountOf(event, relayAuthor));
  // A message is changed by whoever signed it, by a desk for a desk's (as in Team reviews), and by the owner of a
  // workflow for what its workflow posted.
  const mayChange = (change, target) =>
    change.pubkey === target.pubkey || (DESKS.has(change.pubkey) && desk(target)) || change.pubkey === accountOf(target, relayAuthor);
  const textNow = (target) => {
    const changes = about.get(target.id) || [];
    const gone = (c) =>
      ((c.kind === 5 || c.kind === 9005) && mayChange(c, target)) || (c.kind === 5 && tagsOf(c, "k").some((tag) => tag[1] === "9"));
    if (changes.some(gone)) return null;
    const edits = changes.filter((c) => c.kind === 40003 && mayChange(c, target)).sort(oldest);
    return String((edits[edits.length - 1] || target).content ?? "");
  };
  const repliesTo = (id) => (about.get(id) || []).filter((event) => event.kind === 9 && rootOf(event) === id).sort(oldest);
  return { textNow, repliesTo };
}

/** What is waiting on `viewer`: a top-level message from an agent that names them and asks something, until
 *   a review: someone it names answers plainly, as in Team reviews (so the two never disagree);
 *   a question: the viewer replies in its thread;
 *   either: the asking side closes it ("Reviewed by ...", "No longer needed ...") in a reply or by editing the
 *   message into that line, or the message is deleted.
 * Only messages posted at or after `since` count: the replies to older ones were never read, so nothing could
 * tell an answered one from an open one. Newest first. */
function waitingOn(viewer, events, isBot, relayAuthor, since = 0) {
  const threads = threadsOf(events, relayAuthor);
  const sameSide = (a, b) => a === b || (DESKS.has(a) && DESKS.has(b));
  const waiting = [];
  for (const event of events) {
    if (!event || event.kind !== 9 || !(event.created_at >= since) || rootOf(event) || tagsOf(event, "h").length !== 1) continue;
    const by = accountOf(event, relayAuthor);
    const people = namedIn(event);
    if (!isBot(by) || !people.includes(viewer)) continue;
    const text = threads.textNow(event);
    if (text === null || closingOf(text)) continue;
    const ask = askOf(text, event.content);
    if (!ask) continue;
    const settled = threads.repliesTo(event.id).some((reply) => {
      const said = threads.textNow(reply);
      if (said === null) return false;
      if (sameSide(accountOf(reply, relayAuthor), by) && closingOf(said)) return true;
      return ask.kind === "question" ? reply.pubkey === viewer : people.includes(reply.pubkey) && readAnswer(said);
    });
    if (!settled) waiting.push({ id: event.id, channelId: tagsOf(event, "h")[0][1], at: event.created_at, by, kind: ask.kind, text: ask.text, more: ask.more });
  }
  return waiting.sort((a, b) => b.at - a.at);
}

/** What a message with no words carries, in words: "Posted a picture", "Posted a file", or "" for nothing at all. */
function attachedTo(event, text) {
  const kinds = tagsOf(event, "imeta").map((tag) => {
    const field = (name) => (tag.slice(1).find((one) => String(one).startsWith(`${name} `)) || "").slice(name.length + 1);
    return field("m") ? field("m").startsWith("image/") : /\.(?:png|jpe?g|gif|webp|avif)(?:[?#]|$)/i.test(field("url"));
  });
  if (String(text).search(PICTURE) >= 0 || kinds.includes(true)) return "Posted a picture";
  return kinds.length ? "Posted a file" : "";
}

/** What agents posted in `rooms` since `since`: one row per thread and agent, holding the agent's latest message
 * there (a review's "Reviewed by ..." line is the news, not the question it closed). A reply carries `about`: who
 * started the thread and its first line, when that message is among `events`, still there, and in the same room
 * as the reply (a person's words are never shown from another room). Newest first. */
function workIn(rooms, events, isBot, relayAuthor, since, viewer) {
  const threads = threadsOf(events, relayAuthor);
  const byId = new Map();
  for (const event of events) if (event && event.kind === 9) byId.set(event.id, event);
  const aboutOf = (root, roomId) => {
    const first = byId.get(root);
    const where = first ? tagsOf(first, "h") : [];
    if (where.length !== 1 || where[0][1] !== roomId) return null;
    const said = threads.textNow(first);
    if (!said) return null;
    const ask = askOf(said, first.content);
    const text = ask && ask.kind !== "question" ? ask.text : firstLine(said, 120);
    return text ? { by: accountOf(first, relayAuthor), text } : null;
  };
  const latest = new Map();
  for (const event of events) {
    if (!event || event.kind !== 9 || !(event.created_at >= since)) continue;
    const room = tagsOf(event, "h");
    if (room.length !== 1 || !rooms.has(room[0][1])) continue;
    const by = accountOf(event, relayAuthor);
    if (!isBot(by)) continue;
    const said = threads.textNow(event);
    if (said === null) continue;
    // A message that is only a picture or a file is still the agent's latest word there.
    // A review asked of somebody reads as what happened: "Asked @ayman: May we ...?", not as the post's own form.
    const review = askOf(said, event.content);
    const asked = review && review.kind !== "question" ? `Asked ${review.who}${review.kind === "practice" ? " (practice)" : ""}: ${review.text}` : "";
    const text = (asked ? cut(asked, 170) : firstLine(said)) || attachedTo(event, said);
    if (!text) continue;
    const root = rootOf(event) || "";
    const key = `${root || event.id}:${by}`;
    const seen = latest.get(key);
    const count = (seen ? seen.count : 0) + 1;
    if (seen && seen.at >= event.created_at) seen.count = count;
    else latest.set(key, { id: event.id, root, channelId: room[0][1], at: event.created_at, by, text, names: namedIn(event).includes(viewer), about: root ? aboutOf(root, room[0][1]) : null, count });
  }
  return [...latest.values()].sort((a, b) => b.at - a.at);
}

/** "5 min ago", "3 h ago", "yesterday", "4 days ago". */
function ago(at, now) {
  const seconds = Math.max(0, now - at);
  if (seconds < 90) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  const days = Math.floor(seconds / 86400);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

export const agentsFormat = { DESKS, rootOf, accountOf, namedIn, cut, linesOf, firstLine, reviewOf, askOf, readAnswer, closingOf, waitingOn, workIn, ago };

// ---------- The plugin ----------

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;
  const PLUGIN_ID = (ctx.pluginOwner && ctx.pluginOwner.id) || "communityagents.roster";
  const PAGE_ID = "community-agents";
  // #general is the whole community's room, and direct messages aren't "a channel to ask in".
  const NEVER_ASK_IN = /^(general|dm)$/i;
  const RELOAD_AFTER_MS = 60000;
  const WORK_AFTER_MS = 180000;
  const MIN_GAP_MS = 5000;
  const ASK_DAYS = 45; // as far back as Team reviews reads what names you (its MINE_DAYS)
  const WORK_DAYS = 7;
  const WORK_PAGES = 4; // of 500 messages each
  const nowSeconds = () => Math.floor(Date.now() / 1000);

  // ---------- What this plugin has started, so all of it stops with the plugin ----------

  let gone = false;
  let pulse = null;
  const laters = new Map(); // name -> timer: one pending "do this shortly" per name
  const reads = new Set(); // reads under way: { controller, timer }
  const stops = new Set(); // every live subscriber's own unsubscribe
  /** Ends the reads under way: their timers, and the reads themselves where Buzz honours the signal. */
  function stopReads() {
    for (const entry of [...reads]) {
      entry.cut = true;
      if (entry.timer) clearTimeout(entry.timer);
      try {
        if (entry.controller) entry.controller.abort();
      } catch {
        // Already over.
      }
    }
    reads.clear();
  }
  function soon(name, run, ms) {
    if (gone) return;
    if (laters.has(name)) clearTimeout(laters.get(name));
    laters.set(
      name,
      setTimeout(() => {
        laters.delete(name);
        if (!gone) run();
      }, ms),
    );
  }
  /** A signal for one round of reads, which gives up after `ms`. `done()` when the round is over. */
  function guard(ms) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const entry = { controller, cut: false, timer: controller ? setTimeout(() => controller.abort(), ms) : null };
    reads.add(entry);
    return {
      options: { priority: "background", ...(controller ? { signal: controller.signal } : {}) },
      /** Call before each read: no read starts once the plugin is going or nobody is looking. */
      check() {
        if (gone || !listeners.size) entry.cut = true;
        if (entry.cut) throw new Error("nobody is looking");
      },
      /** True when the round was stopped on purpose, which is not a failure. */
      cut: () => entry.cut,
      done() {
        if (entry.timer) clearTimeout(entry.timer);
        reads.delete(entry);
      },
    };
  }
  function stopEverything() {
    gone = true;
    if (pulse) clearInterval(pulse);
    pulse = null;
    for (const timer of laters.values()) clearTimeout(timer);
    laters.clear();
    stopReads();
    for (const stop of [...stops]) stop();
  }
  if (typeof ctx.effect === "function") ctx.effect(() => stopEverything);

  // ---------- Reading the community ----------

  function relayNow() {
    try {
      return ctx.relay.snapshot() || {};
    } catch {
      return {};
    }
  }

  // Buzz keeps only the profiles and channels this client has come across, so on attach the plugin reads the
  // community's profiles and channels from the relay once a minute at most. Reading the profiles puts them in
  // Buzz's own profile cache, which checks who owns each agent; the channel events are kept here.
  const listeners = new Set();
  const notifyAll = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A listener's own problem.
      }
    }
  };
  const loads = new WeakMap(); // session -> { at, channels, agents, failed, done }

  const tagOf = (event, name) => tagsOf(event, name)[0];
  const isRoomKind = (kind) => !kind || kind === "stream" || kind === "forum";

  /** The relay's channel metadata (kind 39000) and member lists (kind 39002), newest of each, as channels. */
  function relayChannels(events) {
    const newest = { 39000: new Map(), 39002: new Map() };
    for (const event of Array.isArray(events) ? events : []) {
      const id = event && newest[event.kind] && (tagOf(event, "d") || [])[1];
      if (!id) continue;
      const seen = newest[event.kind].get(id);
      if (!seen || seen.created_at < event.created_at) newest[event.kind].set(id, event);
    }
    const channels = [];
    for (const [id, meta] of newest[39000]) {
      const roster = newest[39002].get(id);
      channels.push({
        id,
        name: (tagOf(meta, "name") || [])[1] || "",
        visibility: tagOf(meta, "private") ? "private" : "public",
        archived: Boolean(tagOf(meta, "archived")),
        huddle: Boolean(tagOf(meta, "huddle")),
        type: (tagOf(meta, "t") || [])[1] || null,
        joinRole: (tagOf(meta, "join_role") || [])[1] || null,
        members: roster ? roster.tags.filter((t) => Array.isArray(t) && t[0] === "p" && t[1]).map((t) => t[1]) : [],
      });
    }
    return channels;
  }

  /** The agent profiles among the relay's kind-0 events, newest per key: marked bot, or carrying an owner
   * attestation ("auth" tag). Buzz's profile store is a cache with a size limit, so an agent it has evicted, or
   * never loaded, is still listed from these. */
  function relayAgents(events) {
    const newest = new Map();
    for (const event of Array.isArray(events) ? events : []) {
      if (!event || event.kind !== 0 || !HEX.test(event.pubkey)) continue;
      const seen = newest.get(event.pubkey);
      if (!seen || seen.created_at < event.created_at) newest.set(event.pubkey, event);
    }
    const agents = new Map();
    for (const [pubkey, event] of newest) {
      let content = {};
      try {
        content = JSON.parse(event.content || "{}") || {};
      } catch {
        content = {};
      }
      if (content.bot !== true && !tagOf(event, "auth")) continue;
      const name = [content.display_name, content.name].find((value) => typeof value === "string" && value.trim());
      agents.set(pubkey, {
        name: name ? name.trim() : "",
        picture: typeof content.picture === "string" ? content.picture : "",
        about: typeof content.about === "string" ? content.about : "",
      });
    }
    return agents;
  }

  // Buzz takes at most 500 events per relay read, so a read pages back by created_at.
  const PAGE = 500;
  const MAX_PAGES = 8;

  /** Every page of one filter, newest first, up to `most` pages. `read(filters)` gives one read's events.
   * `full()` is called when the last page allowed was still full, so older events were left unread. */
  async function pagesOf(read, filter, most, full) {
    const events = new Map();
    let until;
    for (let page = 0; page < most; page++) {
      const batch = await read([{ ...filter, limit: PAGE, ...(until === undefined ? {} : { until }) }]);
      const before = events.size;
      for (const event of batch) events.set(event.id, event);
      if (batch.length < PAGE || events.size === before) return [...events.values()];
      until = Math.min(...batch.map((event) => Number(event.created_at) || 0));
    }
    if (full) full();
    return [...events.values()];
  }


  /** Reads the community's profiles and channels, once a minute at most. Resolves when what there is has been read. */
  function loadCommunity(session) {
    if (gone || !session || typeof session.readRemote !== "function") return Promise.resolve();
    const last = loads.get(session);
    if (last && Date.now() - last.at < RELOAD_AFTER_MS) return last.done;
    const channelsSoFar = last ? last.channels : [];
    const agentsSoFar = last ? last.agents : new Map();
    const round = guard(30000);
    const read = async (filters) => {
      round.check();
      const batch = await session.readRemote(filters, round.options);
      return (Array.isArray(batch) ? batch : []).filter((event) => event && event.id);
    };
    // Reading the profiles puts them in Buzz's own cache; the channel events are kept here.
    const done = Promise.allSettled([pagesOf(read, { kinds: [0] }, MAX_PAGES), pagesOf(read, { kinds: [39000, 39002] }, MAX_PAGES)]).then(
      ([profiles, channels]) => {
        round.done();
        if (round.cut()) {
          // Stopped because nobody was looking: not a failure. What was known stays, and it is read again at once
          // if somebody is looking by now (a page closed and opened in the same moment).
          loads.set(session, { at: 0, channels: channelsSoFar, agents: agentsSoFar, failed: last ? last.failed : false, done: Promise.resolve() });
          if (!gone && listeners.size) refresh(false);
          return;
        }
        loads.set(session, {
          at: Date.now(),
          channels: channels.status === "fulfilled" ? relayChannels(channels.value) : channelsSoFar,
          agents: profiles.status === "fulfilled" ? relayAgents(profiles.value) : agentsSoFar,
          failed: profiles.status === "rejected" || channels.status === "rejected",
          done: Promise.resolve(),
        });
        if (!gone) notifyAll();
      },
    );
    loads.set(session, { at: Date.now(), channels: channelsSoFar, agents: agentsSoFar, failed: last ? last.failed : false, done });
    return done;
  }

  const profilesOf = (session) => {
    try {
      const profiles = session && session.profiles && session.profiles.snapshot ? session.profiles.snapshot() : null;
      return profiles && typeof profiles.forEach === "function" ? profiles : null;
    } catch {
      return null;
    }
  };
  const listedChannels = (session) => {
    try {
      return (session && session.channels && session.channels.list && session.channels.list().channels) || [];
    } catch {
      return [];
    }
  };
  const joined = (channel, viewer) => {
    if (!channel || !viewer) return false;
    const membership = channel.viewerMembership;
    return membership ? membership.joined === true : Array.isArray(channel.members) && channel.members.includes(viewer);
  };
  /** Every conversation the viewer is in, direct messages included: never an archived one or a huddle. */
  function joinedOf(session, viewer) {
    return listedChannels(session).filter(
      (c) => c && typeof c.id === "string" && typeof c.name === "string" && c.name.trim() && !c.archived && !c.cached && !c.huddle && joined(c, viewer),
    );
  }
  /** The rooms among them: channels and forums. */
  const roomsOf = (session, viewer) => joinedOf(session, viewer).filter((c) => isRoomKind(c.channelType || c.type));
  /** Every agent's key: from Buzz's own profile cache, plus the ones only the relay read holds. */
  function agentKeys(session) {
    const keys = new Set();
    const profiles = profilesOf(session);
    if (profiles) profiles.forEach((profile, key) => profile && profile.isAgent && HEX.test(key) && keys.add(key));
    for (const key of ((loads.get(session) || {}).agents || new Map()).keys()) {
      const cached = profiles && profiles.get ? profiles.get(key) : null;
      if (!(cached && cached.isAgent === false)) keys.add(key);
    }
    return keys;
  }

  // ---------- Reading what agents posted ----------
  // One round of reads as the viewer, every three minutes at most while something shows them, and at once when
  // the viewer's rooms change:
  //   1. the agents' messages that name the viewer (45 days, as Team reviews);
  //   2. the agents' messages in the viewer's rooms (7 days);
  //   3. the first message of each thread an agent replied in, so a reply can say what it answers;
  //   4. the replies to what was asked of the viewer;
  //   5. the edits and deletions of all of those, replies included: an answer can be changed or taken back.
  // Each round starts from nothing, so a message the relay no longer hands out is gone from the page too. A round
  // that fails keeps the last good one on the page.

  const works = new WeakMap(); // session -> { at, busy, queued, loaded, failed, events, rooms, agents }
  const marksOf = (session, viewer) => ({
    rooms: joinedOf(session, viewer).map((c) => c.id).sort().join(","),
    agents: agentKeys(session).size,
  });

  async function loadWork(session, viewer, force) {
    if (gone || !session || typeof session.readRemote !== "function" || !HEX.test(viewer || "")) return;
    const last = works.get(session) || { at: 0, busy: false, queued: false, loaded: false, failed: false, more: { named: false, posted: false }, events: new Map(), rooms: null, agents: -1 };
    if (last.busy) return;
    const marks = marksOf(session, viewer);
    const age = Date.now() - last.at;
    const again = () => refresh(false);
    if (last.rooms === marks.rooms || last.rooms === null) {
      const wanted = force || last.queued || last.agents !== marks.agents || age >= (last.failed ? 30000 : WORK_AFTER_MS);
      if (!wanted) return;
      if (age < MIN_GAP_MS) {
        // Too soon after the last round: wait out the gap, and say so on the page when a person asked.
        if (force && !last.queued) {
          works.set(session, { ...last, queued: true });
          notifyAll();
        }
        return soon("work", again, MIN_GAP_MS - age + 50);
      }
    }
    works.set(session, { ...last, busy: true, queued: false });
    notifyAll();
    const round = guard(90000);
    const events = new Map();
    /** One read, its events kept in `into`. */
    const reader = (into) => async (filters) => {
      round.check();
      const batch = await session.readRemote(filters, round.options);
      const list = (Array.isArray(batch) ? batch : []).filter((event) => event && HEX.test(event.id || ""));
      for (const event of list) into.set(event.id, event);
      return list;
    };
    const read = reader(events);
    /** Events that name any of `ids` under `key` ("ids" or "#e"): 150 ids to a filter, four filters to a read.
     * Buzz hands back 500 events a filter at most, so a read that comes back that full may have been cut short:
     * its ids are then read again on their own, in halves while a half is still full, and a single id's events
     * page by page. Nothing is dropped unseen (as Team reviews reads its replies). */
    const naming = async (filter, key, ids, via = read) => {
      const got = new Map();
      const keep = (list) => {
        for (const event of list) got.set(event.id, event);
        return list.length;
      };
      const alone = async (some) => {
        if (keep(await via([{ ...filter, [key]: some, limit: PAGE }])) < PAGE) return;
        if (some.length > 1) {
          const half = Math.ceil(some.length / 2);
          await alone(some.slice(0, half));
          await alone(some.slice(half));
        } else keep(await pagesOf(via, { ...filter, [key]: some }, MAX_PAGES));
      };
      for (let i = 0; i < ids.length; i += 600) {
        const parts = [];
        for (let j = i; j < Math.min(ids.length, i + 600); j += 150) parts.push(ids.slice(j, j + 150));
        const full = keep(await via(parts.map((some) => ({ ...filter, [key]: some, limit: PAGE })))) >= PAGE;
        if (full && key !== "ids") for (const some of parts) await alone(some);
      }
      return [...got.values()];
    };
    const idsOf = (list) => [...new Set(list.map((event) => event.id))];
    const more = { named: false, posted: false };
    let failed = false;
    try {
      const authors = [...new Set([...agentKeys(session), ...DESKS, ...(HEX.test(session.relayAuthor || "") ? [session.relayAuthor] : [])])].slice(0, 500);
      const rooms = roomsOf(session, viewer).map((c) => c.id);
      const now = nowSeconds();
      // At most 2,000 messages that name the viewer and 2,000 in their rooms a round. Past that the page says so.
      // The two are read side by side, and so are the two reads after them, so a busy member's round stays short.
      const [named, posted] = await Promise.all([
        pagesOf(read, { kinds: [9], authors, "#p": [viewer], since: now - ASK_DAYS * 86400 }, WORK_PAGES, () => (more.named = true)),
        rooms.length ? pagesOf(read, { kinds: [9], authors, "#h": rooms, since: now - WORK_DAYS * 86400 }, WORK_PAGES, () => (more.posted = true)) : [],
      ]);
      const found = [...named, ...posted];
      const known = new Set(found.map((event) => event.id));
      // A thread's first message is somebody's own words: it is asked for only in the viewer's rooms. It only adds
      // "Answering ..." to a row, so a relay that refuses the read costs that line and nothing else.
      const roots = [...new Set(found.map(rootOf).filter((id) => id && !known.has(id)))];
      // They are read aside and join the rest only whole: a part of them would sit here without its replies and
      // deletions, and could show a deleted message or bring back an answered question.
      const firstsRead = rooms.length
        ? naming({ kinds: [9], "#h": rooms }, "ids", roots, reader(new Map())).then(
            (list) => {
              for (const event of list) events.set(event.id, event);
              return list;
            },
            (reason) => {
              if (round.cut()) throw reason;
              return [];
            },
          )
        : Promise.resolve([]);
      // Replies are read for everything that may be listed as waiting, however it was found.
      const asked = (list) => list.filter((event) => !rootOf(event) && namedIn(event).includes(viewer));
      const [firsts, replies] = await Promise.all([firstsRead, naming({ kinds: [9] }, "#e", idsOf(asked(found)))]);
      const late = asked(firsts).filter((event) => !known.has(event.id));
      const lateReplies = late.length ? await naming({ kinds: [9] }, "#e", idsOf(late)) : [];
      await naming({ kinds: [5, 9005, 40003] }, "#e", idsOf([...found, ...firsts, ...replies, ...lateReplies]));
    } catch {
      failed = true;
    }
    round.done();
    if (gone) return;
    if (failed && round.cut()) {
      // Stopped because nobody was looking: not a failure. Read again at once if somebody is looking by now.
      works.set(session, { ...last, busy: false, queued: false });
      if (listeners.size) refresh(false);
      return;
    }
    works.set(session, {
      at: Date.now(),
      busy: false,
      queued: false,
      loaded: last.loaded || !failed,
      failed,
      more: failed ? last.more : more,
      events: failed ? last.events : events,
      rooms: marks.rooms,
      agents: marks.agents,
    });
    notifyAll();
    // The rooms or the agents became known while this round was reading: read with them.
    const after = marksOf(session, viewer);
    if (!failed && after.rooms !== marks.rooms) again();
    else if (!failed && after.agents !== marks.agents) soon("work", again, MIN_GAP_MS + 50);
  }

  /** Reads the community and then what its agents posted. Each part keeps to its own pace unless `force`. */
  function refresh(force) {
    if (gone) return;
    const snap = relayNow();
    const session = snap.session;
    if (!session) return;
    const viewer = snap.viewer || session.viewer || "";
    Promise.resolve(loadCommunity(session))
      .catch(() => {})
      .then(() => loadWork(session, viewer, force))
      .catch(() => {});
  }

  /** Channels where the viewer can ask the agent: the rooms they share first, #agents after a team's own room, then
   * public ones the viewer hasn't joined (join: true). Never #general, a direct message, a huddle or an archived room. */
  function askChannels(listed, fromRelay, pubkey, viewer) {
    const usable = [];
    const seen = new Set();
    const consider = (c, fromList) => {
      if (!c || !c.id || seen.has(c.id)) return;
      const name = typeof c.name === "string" ? clip(c.name.trim().replace(/^#/, ""), NAME_MAX) : "";
      const never = !name || NEVER_ASK_IN.test(name) || c.archived || c.cached || c.huddle || !isRoomKind(c.channelType || c.type);
      // What Buzz's own list says about a room stands, even where its members aren't loaded: the relay's copy of a
      // huddle or an archived room is not offered either.
      if (never && fromList) seen.add(c.id);
      if (never || !Array.isArray(c.members) || !c.members.includes(pubkey)) return;
      seen.add(c.id);
      const isJoined =
        !viewer || c.members.includes(viewer) || Boolean(c.viewerMembership && c.viewerMembership.joined === true);
      if (isJoined && (fromList ? !c.readOnly && c.viewerRole !== "guest" : true)) usable.push({ id: c.id, name, join: false });
      else if (!isJoined && c.visibility === "public" && c.joinRole !== "guest") usable.push({ id: c.id, name, join: true });
    };
    for (const c of listed) consider(c, true);
    for (const c of fromRelay) consider(c, false);
    const everyone = (c) => Number(/^agents$/i.test(c.name));
    return usable.sort((a, b) => Number(a.join) - Number(b.join) || everyone(a) - everyone(b) || a.name.localeCompare(b.name));
  }

  function readRoster() {
    const snap = relayNow();
    const session = snap.session;
    const viewer = snap.viewer || (session && session.viewer) || null;
    const profiles = profilesOf(session);
    const nameOf = (key) => {
      const profile = profiles && profiles.get ? profiles.get(key) : null;
      const fromRelay = session ? ((loads.get(session) || {}).agents || new Map()).get(key) : null;
      return clip((profile && !profile.nameIsFallback && profile.name) || (fromRelay && fromRelay.name) || `${String(key).slice(0, 8)}...`, NAME_MAX);
    };
    const base = { origin: snap.origin || null, viewer, agents: [], rooms: [], nameOf, roomName: () => "", place: () => "a room" };
    if (!base.origin || !profiles) return { ...base, status: "waiting" };
    const channels = listedChannels(session);
    const load = loads.get(session) || {};
    const fromRelay = load.channels || [];
    const names = new Map();
    const direct = new Set();
    for (const c of [...fromRelay, ...channels]) {
      if (!c || !c.id) continue;
      if (typeof c.name === "string" && c.name.trim()) names.set(c.id, clip(c.name.trim().replace(/^#/, ""), NAME_MAX));
      if (!isRoomKind(c.channelType || c.type)) direct.add(c.id);
    }
    const agents = [];
    for (const pubkey of agentKeys(session)) {
      const cached = profiles.get ? profiles.get(pubkey) : null;
      const found = (load.agents || new Map()).get(pubkey) || {};
      const profile = cached && cached.isAgent ? cached : { name: found.name, nameIsFallback: !found.name, picture: found.picture, about: found.about };
      let presence;
      try {
        presence = session.presence && session.presence.status ? session.presence.status(pubkey) : undefined;
      } catch {
        presence = undefined;
      }
      agents.push({
        pubkey,
        name: clip((!profile.nameIsFallback && profile.name) || `${pubkey.slice(0, 8)}...`, NAME_MAX),
        picture: typeof profile.picture === "string" ? profile.picture : "",
        about: typeof profile.about === "string" ? clip(profile.about.trim(), ABOUT_MAX) : "",
        presence: ["online", "away", "offline"].includes(presence) ? presence : undefined,
        askIn: askChannels(channels, fromRelay, pubkey, viewer),
      });
    }
    agents.sort((a, b) => a.name.localeCompare(b.name));
    return {
      ...base,
      status: "ready",
      agents,
      rooms: roomsOf(session, viewer),
      roomName: (id) => names.get(id) || "",
      // Where a message is, in words: "#finance", or "a direct message".
      place: (id) => (direct.has(id) ? "a direct message" : names.get(id) ? `#${names.get(id)}` : "a room"),
      partial: Boolean(load.failed),
    };
  }

  let workCache = null; // the last answer, kept while nothing it was made from has changed
  function readWork() {
    const snap = relayNow();
    const session = snap.session;
    const viewer = snap.viewer || (session && session.viewer) || "";
    const state = session ? works.get(session) : null;
    if (!state) return { loaded: false, busy: false, failed: false, at: 0, more: { named: false, posted: false }, waiting: [], work: [] };
    const bots = agentKeys(session);
    for (const key of DESKS) bots.add(key);
    const rooms = new Set(roomsOf(session, viewer).map((c) => c.id));
    const mine = new Set(joinedOf(session, viewer).map((c) => c.id));
    const mark = `${viewer}:${bots.size}:${[...mine].join(",")}`;
    if (workCache && workCache.state === state && workCache.mark === mark) return workCache.answer;
    const events = [...state.events.values()];
    const relayAuthor = session.relayAuthor || "";
    const isBot = (key) => bots.has(key);
    // Only where the viewer can answer: a question in a room they are in; a review there or in a direct message,
    // as Team reviews has it. A plain question in a direct message is left out, since that chat has no threads to
    // tell an answered one from an open one.
    const waiting = waitingOn(viewer, events, isBot, relayAuthor, nowSeconds() - ASK_DAYS * 86400).filter(
      (item) => rooms.has(item.channelId) || (item.kind !== "question" && mine.has(item.channelId)),
    );
    const open = new Set(waiting.map((item) => item.id));
    const answer = {
      loaded: state.loaded,
      busy: state.busy || state.queued,
      failed: state.failed,
      at: state.at,
      more: state.more,
      waiting,
      // What still waits on the viewer is listed once, above: not again as something done, and an agent's
      // follow-up in its thread points up at it without repeating its words.
      work: workIn(rooms, events, isBot, relayAuthor, nowSeconds() - WORK_DAYS * 86400, viewer)
        .filter((row) => !open.has(row.id))
        .map((row) => (open.has(row.root) ? { ...row, about: { by: row.by, text: "", waiting: true } } : row)),
    };
    workCache = { state, mark, answer };
    return answer;
  }

  /** Calls listener when the community, its profiles, its channels or its agents' messages change. Returns the
   * unsubscribe. While anything listens, the messages are read again every few minutes. */
  function subscribeRoster(listener) {
    if (gone) return () => {};
    listeners.add(listener);
    if (!pulse) pulse = setInterval(() => refresh(false), 60000);
    let sessionOffs = [];
    const detach = () => {
      for (const off of sessionOffs) {
        try {
          off();
        } catch {
          // Already gone.
        }
      }
      sessionOffs = [];
    };
    // The room list often arrives after the first read. When Buzz says it has loaded, read at once; when the
    // list changes later, shortly after, so a burst of changes is one read.
    const onRooms = () => {
      soon("rooms", () => refresh(false), 300);
      listener();
    };
    const attach = () => {
      detach();
      const session = relayNow().session;
      // Load the channel list even when Channels isn't open, so the rooms and Ask can be found.
      try {
        const loading = session && session.channels && session.channels.ensureList ? session.channels.ensureList() : null;
        if (loading && typeof loading.then === "function") {
          loading.then(
            () => {
              refresh(false);
              listener();
            },
            () => {},
          );
        }
      } catch {
        // An older host without ensureList.
      }
      refresh(false);
      const stores = [
        [session && session.profiles, "subscribe", listener],
        [session && session.channels, "subscribe", onRooms],
        [session && session.channels, "subscribeList", onRooms],
      ];
      for (const [store, method, tell] of stores) {
        if (!store || typeof store[method] !== "function") continue;
        try {
          const off = store[method](tell);
          if (typeof off === "function") sessionOffs.push(off);
        } catch {
          // An older host without this store.
        }
      }
    };
    let offRelay = null;
    try {
      offRelay = ctx.relay.subscribe(() => {
        attach();
        listener();
      });
    } catch {
      offRelay = null;
    }
    attach();
    const stop = () => {
      if (!stops.delete(stop)) return;
      listeners.delete(listener);
      if (!listeners.size) {
        if (pulse) clearInterval(pulse);
        pulse = null;
        for (const timer of laters.values()) clearTimeout(timer);
        laters.clear();
        stopReads();
      }
      detach();
      if (typeof offRelay === "function") {
        try {
          offRelay();
        } catch {
          // Already gone.
        }
      }
    };
    stops.add(stop);
    return stop;
  }

  function useRoster() {
    const [, setTick] = React.useState(0);
    React.useEffect(() => subscribeRoster(() => setTick((n) => n + 1)), []);
    return readRoster();
  }

  async function open(roster, target) {
    const result = await ctx.navigation.open({
      version: 1,
      kind: "conversation",
      scope: { viewer: roster.viewer, communityOrigin: roster.origin },
      ...target,
    });
    if (result && typeof result === "object" && result.status && result.status !== "opened") {
      throw new Error("Buzz couldn't open that. You may no longer be in that room.");
    }
  }

  // ---------- Look ----------

  const TONES = {
    ok: { background: "var(--surface-categorical-green)", color: "var(--text-categorical-green)" },
    warn: { background: "var(--surface-categorical-amber)", color: "var(--text-categorical-amber)" },
    ask: { background: "var(--surface-categorical-purple)", color: "var(--text-categorical-purple)" },
    plain: { background: "var(--surface-inset)", color: "var(--text-secondary)" },
  };
  const styles = {
    page: { padding: "var(--space-panel-inset, 20px)", display: "flex", flexDirection: "column", gap: "var(--space-5, 20px)", minWidth: 0, maxWidth: "62rem" },
    section: { display: "flex", flexDirection: "column", gap: "var(--space-3, 12px)", minWidth: 0, scrollMarginTop: "var(--space-4, 16px)" },
    head: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-2, 8px)" },
    list: { listStyle: "none", margin: 0, padding: 0, overflow: "hidden" },
    row: {
      display: "flex",
      flexWrap: "wrap",
      alignItems: "center",
      gap: "var(--space-2, 8px) var(--space-3, 12px)",
      padding: "var(--space-3, 12px) var(--space-4, 16px)",
      minWidth: 0,
    },
    rowButton: {
      display: "flex",
      flexWrap: "wrap",
      alignItems: "baseline",
      gap: "var(--space-1, 4px) var(--space-3, 12px)",
      width: "100%",
      padding: "var(--space-2, 8px) var(--space-4, 16px)",
      border: "none",
      background: "transparent",
      color: "inherit",
      font: "inherit",
      textAlign: "start",
      cursor: "pointer",
      minWidth: 0,
    },
    muted: { color: "var(--text-secondary)", margin: 0 },
    faint: { color: "var(--text-tertiary)", margin: 0, fontSize: "0.8125rem" },
    strong: { fontWeight: 500, color: "var(--text-primary)", overflowWrap: "anywhere" },
    pill: { display: "inline-block", fontSize: "0.8125rem", lineHeight: 1.5, padding: "0 var(--space-2, 8px)", borderRadius: "var(--radius-pill, 999px)", whiteSpace: "nowrap" },
    h2: { margin: 0, fontSize: "1.0625rem" },
    h3: { margin: 0, fontSize: "0.9375rem", padding: "var(--space-3, 12px) var(--space-4, 16px) var(--space-1, 4px)" },
    input: {
      font: "inherit",
      color: "var(--text-primary)",
      background: "var(--surface-inset)",
      border: "1px solid var(--border-primary)",
      borderRadius: "var(--radius-md, 8px)",
      padding: "var(--space-2, 8px) var(--space-3, 12px)",
      width: "100%",
      maxWidth: "24rem",
      boxSizing: "border-box",
    },
  };
  const line = (index) => (index ? { borderTop: "1px solid var(--border-primary)" } : null);
  const pill = (label, tone) => h("span", { style: { ...styles.pill, ...TONES[tone || "plain"] } }, label);
  const presenceTone = { online: "ok", away: "warn", offline: "plain" };
  const presenceLabel = { online: "Online", away: "Away", offline: "Offline" };
  const ASK_LABEL = { review: "Review", practice: "Practice review", question: "Question" };
  // Words that say nothing about what somebody needs, left out of the agent search.
  const SMALL_WORDS = new Set("a an the is are was on in of for to my our with and or what which who whom how do does did i me we about can any".split(" "));

  const Button = (props) => {
    const ui = ctx.reflect.get("ui");
    return ui && ui.Button
      ? h(ui.Button, props)
      : h("button", { type: "button", onClick: props.onClick, disabled: props.disabled, "aria-pressed": props["aria-pressed"] }, props.children);
  };

  // ---------- The page ----------

  function Section({ id, title, count, sub, tools, children, at }) {
    return h(
      "section",
      { ref: at, id: `agents-${id}`, "aria-label": title, style: styles.section },
      h(
        "div",
        { style: styles.head },
        h("h2", { style: styles.h2 }, title),
        count ? pill(String(count), id === "waiting" ? "ask" : "plain") : null,
        h("span", { style: { flex: 1 } }),
        tools || null,
      ),
      sub ? h("p", { style: styles.muted }, sub) : null,
      children,
    );
  }

  function Waiting({ roster, items, now, onNote }) {
    const [busy, setBusy] = React.useState("");
    const go = async (item) => {
      setBusy(item.id);
      onNote("");
      try {
        await open(roster, { channelId: item.channelId, messageId: item.id, threadRootId: item.id });
      } catch (error) {
        onNote(String((error && error.message) || error));
      } finally {
        setBusy("");
      }
    };
    return h(
      "ul",
      { className: "ui-card", style: styles.list },
      ...items.map((item, index) =>
        h(
          "li",
          { key: item.id, style: { ...styles.row, ...line(index) } },
          h(
            "div",
            { style: { flex: "1 1 18rem", minWidth: 0, display: "flex", flexDirection: "column", gap: "var(--space-half, 2px)" } },
            h("div", { style: styles.strong }, item.text),
            item.more ? h("div", { style: { color: "var(--text-secondary)", overflowWrap: "anywhere" } }, item.more) : null,
            h(
              "div",
              { style: { ...styles.faint, display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-2, 8px)" } },
              pill(ASK_LABEL[item.kind], item.kind === "question" ? "plain" : "ask"),
              `${roster.nameOf(item.by)} in ${roster.place(item.channelId)} · ${ago(item.at, now)}`,
            ),
          ),
          h(Button, { variant: index === 0 ? "prominent" : "subtle", disabled: busy === item.id, onClick: () => go(item) }, "Open to answer"),
        ),
      ),
    );
  }

  function Work({ roster, rows, now, onNote }) {
    const [more, setMore] = React.useState({});
    const go = async (row) => {
      onNote("");
      try {
        await open(roster, { channelId: row.channelId, messageId: row.id, ...(row.root ? { threadRootId: row.root } : {}) });
      } catch (error) {
        onNote(String((error && error.message) || error));
      }
    };
    // One card per room, the room with the newest post first.
    const byRoom = new Map();
    for (const row of rows) {
      if (!byRoom.has(row.channelId)) byRoom.set(row.channelId, []);
      byRoom.get(row.channelId).push(row);
    }
    return h(
      "div",
      { style: { display: "flex", flexDirection: "column", gap: "var(--space-3, 12px)" } },
      ...[...byRoom.entries()].map(([roomId, list]) => {
        const shown = more[roomId] ? list : list.slice(0, 4);
        return h(
          "div",
          { key: roomId, className: "ui-card", style: { overflow: "hidden", paddingBottom: "var(--space-1, 4px)" } },
          h("h3", { style: styles.h3 }, roster.place(roomId)),
          h(
            "ul",
            { style: styles.list },
            ...shown.map((row) =>
              h(
                "li",
                { key: row.id },
                h(
                  "button",
                  { type: "button", style: styles.rowButton, onClick: () => go(row), title: "Open this message" },
                  h("span", { style: { ...styles.faint, flex: "0 0 5.5rem" } }, ago(row.at, now)),
                  h(
                    "span",
                    { style: { flex: "1 1 16rem", minWidth: 0, display: "flex", flexDirection: "column", gap: "var(--space-half, 2px)" } },
                    h(
                      "span",
                      { style: { color: "var(--text-secondary)", overflowWrap: "anywhere" } },
                      h("span", { style: { ...styles.strong, marginInlineEnd: "0.5em" } }, roster.nameOf(row.by)),
                      row.text,
                    ),
                    row.about
                      ? h(
                          "span",
                          { style: { ...styles.faint, overflowWrap: "anywhere" } },
                          row.about.waiting
                            ? "Follow-up on what is waiting on you, above"
                            : `${row.about.by === row.by ? "Follow-up on" : `Answering ${row.about.by === roster.viewer ? "you" : roster.nameOf(row.about.by)}`}: ${row.about.text}`,
                        )
                      : row.root
                        ? h("span", { style: styles.faint }, "In a thread")
                        : null,
                  ),
                  row.about && row.about.by === roster.viewer ? pill("Answered you", "ok") : row.names ? pill("Names you", "ask") : null,
                  h("span", { style: { color: "var(--text-secondary)", textDecoration: "underline", whiteSpace: "nowrap", flex: "none" } }, "Open"),
                ),
              ),
            ),
          ),
          list.length > 4
            ? h(
                "div",
                { style: { padding: "0 var(--space-4, 16px) var(--space-2, 8px)" } },
                h(
                  Button,
                  { variant: "subtle", onClick: () => setMore((was) => ({ ...was, [roomId]: !was[roomId] })) },
                  more[roomId] ? "Show fewer" : `Show ${list.length - 4} more`,
                ),
              )
            : null,
        );
      }),
    );
  }

  function AgentRow({ agent, channel, roster, index, focused, onNote }) {
    const [busy, setBusy] = React.useState(false);
    const ref = React.useRef(null);
    React.useEffect(() => {
      if (focused && ref.current && typeof ref.current.scrollIntoView === "function") ref.current.scrollIntoView({ block: "center" });
    }, [focused]);
    // Opening the channel leaves this page, so anything to say about the ask is shown before the click.
    const ask = async () => {
      setBusy(true);
      onNote("");
      try {
        await open(roster, { channelId: channel.id });
      } catch (error) {
        onNote(String((error && error.message) || error));
      } finally {
        setBusy(false);
      }
    };
    return h(
      "li",
      {
        ref,
        "aria-current": focused ? "true" : undefined,
        style: { ...styles.row, ...line(index), ...(focused ? { outline: "2px solid var(--text-categorical-green)", outlineOffset: "-2px" } : {}) },
      },
      agent.picture
        ? h("img", { src: agent.picture, alt: "", width: 28, height: 28, style: { borderRadius: "var(--radius-pill, 999px)", flex: "none" } })
        : null,
      h(
        "div",
        { style: { flex: "1 1 16rem", minWidth: 0, display: "flex", flexDirection: "column", gap: "var(--space-half, 2px)" } },
        h(
          "div",
          { style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-2, 8px)" } },
          h("span", { style: styles.strong }, agent.name),
          agent.presence ? pill(presenceLabel[agent.presence], presenceTone[agent.presence]) : null,
        ),
        agent.about ? h("div", { style: { ...styles.faint, overflowWrap: "anywhere" } }, cut(firstLine(agent.about, 400), 220)) : null,
      ),
      channel
        ? h(
            Button,
            { variant: "subtle", disabled: busy, onClick: ask, title: `Opens #${channel.name}: type @${agent.name} and your ask.` },
            channel.join ? `Join #${channel.name} to ask` : `Ask in #${channel.name}`,
          )
        : h("span", { style: styles.faint }, "Not in a room you can ask in"),
    );
  }

  function Ask({ roster, find, focus, onNote }) {
    const words = find
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word && !SMALL_WORDS.has(word))
      .map((word) => (word.length > 3 ? word.replace(/(es|s)$/, "") : word));
    // One group per room the viewer shares with the agent: a team's own room before #agents. Then the rest.
    const groups = new Map();
    const rest = [];
    for (const agent of roster.agents) {
      const channel = agent.askIn.find((c) => !c.join) || null;
      const hay = `${agent.name} ${agent.about} ${agent.askIn.map((c) => c.name).join(" ")}`.toLowerCase();
      if (!words.every((word) => hay.includes(word))) continue;
      if (!channel) rest.push({ agent, channel: agent.askIn[0] || null });
      else {
        if (!groups.has(channel.id)) groups.set(channel.id, { channel, list: [] });
        groups.get(channel.id).list.push({ agent, channel });
      }
    }
    const everyone = (group) => Number(/^agents$/i.test(group.channel.name));
    const ordered = [...groups.values()].sort((a, b) => everyone(a) - everyone(b) || a.channel.name.localeCompare(b.channel.name));
    const rows = (list) =>
      h(
        "ul",
        { style: styles.list },
        ...list.map(({ agent, channel }, index) =>
          h(AgentRow, { key: agent.pubkey, agent, channel, roster, index, focused: agent.pubkey === focus, onNote }),
        ),
      );
    if (!ordered.length && !rest.length) {
      return h("p", { style: styles.muted }, words.length ? "No agent here matches that." : "No agents in this community yet.");
    }
    const restOpen = words.length > 0 || !ordered.length || rest.some(({ agent }) => agent.pubkey === focus);
    return h(
      "div",
      { style: { display: "flex", flexDirection: "column", gap: "var(--space-3, 12px)" } },
      ...ordered.map((group) =>
        h("div", { key: group.channel.id, className: "ui-card", style: { overflow: "hidden" } }, h("h3", { style: styles.h3 }, `#${group.channel.name}`), rows(group.list)),
      ),
      rest.length
        ? h(
            "details",
            { key: `rest:${restOpen}`, className: "ui-card", style: { overflow: "hidden" }, open: restOpen || undefined },
            h(
              "summary",
              { style: { cursor: "pointer", padding: "var(--space-3, 12px) var(--space-4, 16px)", color: "var(--text-secondary)" } },
              `${rest.length} more ${rest.length === 1 ? "agent" : "agents"} in rooms you haven't joined`,
            ),
            rows(rest),
          )
        : null,
    );
  }

  /** What a sidebar row or an older link asked to show: from the page's route prop, or from Buzz's navigation entry. */
  function routeParams(props) {
    if (props && props.route && props.route.params) return props.route.params;
    try {
      const entry = ctx.navigation.snapshot ? ctx.navigation.snapshot().entry : null;
      const target = entry && entry.target;
      if (target && target.kind === "page" && target.pageId === PAGE_ID && target.route && target.route.params) return target.route.params;
    } catch {
      // An older host without a navigation snapshot.
    }
    return {};
  }

  function AgentsPage(props) {
    const roster = useRoster();
    const state = readWork();
    const [, setTick] = React.useState(0);
    React.useEffect(() => {
      // "5 min ago" moves on, and a sidebar row can ask for another part of this page.
      const clock = setInterval(() => setTick((n) => n + 1), 60000);
      const off = typeof ctx.navigation.subscribe === "function" ? ctx.navigation.subscribe(() => setTick((n) => n + 1)) : null;
      return () => {
        clearInterval(clock);
        if (typeof off === "function") off();
      };
    }, []);
    const params = routeParams(props);
    const show = params.agent ? "ask" : params.show;
    const [note, setNote] = React.useState("");
    const [days, setDays] = React.useState(1);
    const [find, setFind] = React.useState("");
    const parts = { waiting: React.useRef(null), work: React.useRef(null), ask: React.useRef(null) };
    React.useEffect(() => {
      const part = parts[show] && parts[show].current;
      if (part && !params.agent && typeof part.scrollIntoView === "function") part.scrollIntoView({ block: "start" });
    }, [show, params.agent]);

    const now = nowSeconds();
    const ready = roster.status === "ready";
    const work = state.work.filter((row) => row.at >= now - days * 86400);
    const reading = state.loaded
      ? null
      : h("p", { style: styles.muted }, state.failed && !state.busy ? "Buzz couldn't read your rooms just now. Press Refresh to try again." : "Reading your rooms…");
    const span = days === 1 ? "the last 24 hours" : "the last 7 days";
    return h(
      "section",
      { style: styles.page, "aria-label": "Agents" },
      h(
        "header",
        { style: styles.head },
        h(
          "div",
          { style: { flex: "1 1 20rem", minWidth: 0, display: "flex", flexDirection: "column", gap: "var(--space-1, 4px)" } },
          h("h1", { style: { margin: 0 } }, "Agents"),
          h("p", { style: styles.muted }, "What agents need from you, what they did in your rooms, and who to ask."),
        ),
        state.busy || state.loaded ? h("span", { style: styles.faint }, state.busy ? "Reading…" : `Read ${ago(Math.floor(state.at / 1000), now)}`) : null,
        h(Button, { variant: "subtle", disabled: !ready || state.busy, onClick: () => refresh(true) }, "Refresh"),
      ),
      note ? h("p", { role: "status", style: styles.muted }, note) : null,
      !ready ? h("p", { style: styles.muted }, "Buzz is still connecting to this community.") : null,
      ready && state.loaded && (state.failed || roster.partial)
        ? h("p", { role: "status", style: styles.muted }, "Buzz couldn't read everything just now, so something may be missing here. It reads again in a few minutes, or press Refresh.")
        : null,
      ready
        ? h(
            Section,
            { id: "waiting", at: parts.waiting, title: "Waiting on you", count: state.waiting.length },
            reading ||
              (state.waiting.length
                ? h(Waiting, { roster, items: state.waiting, now, onNote: setNote })
                : h("p", { style: styles.muted }, "Nothing is waiting on you.")),
            state.loaded && state.more.named
              ? h("p", { style: styles.faint }, "Agents named you in more than 2,000 messages in 45 days, more than this page reads at once, so the oldest are not here. Team reviews lists every review.")
              : null,
          )
        : null,
      ready
        ? h(
            Section,
            {
              id: "work",
              at: parts.work,
              title: "What agents did",
              sub: `In the rooms you are in, ${span}.`,
              tools: h(
                "div",
                { role: "group", "aria-label": "How far back", style: { display: "flex", gap: "var(--space-1, 4px)" } },
                h(Button, { variant: days === 1 ? "prominent" : "subtle", "aria-pressed": days === 1, onClick: () => setDays(1) }, "24 hours"),
                h(Button, { variant: days === 7 ? "prominent" : "subtle", "aria-pressed": days === 7, onClick: () => setDays(7) }, "7 days"),
              ),
            },
            reading ||
              (work.length
                ? h(Work, { roster, rows: work, now, onNote: setNote })
                : h("p", { style: styles.muted }, roster.rooms.length ? `No agent has posted in your rooms in ${span}.` : "You haven't joined a room in this community yet.")),
            state.loaded && state.more.posted
              ? h("p", { style: styles.faint }, "Agents posted more than 2,000 messages in your rooms this week, more than this page reads at once, so the oldest are not here.")
              : null,
          )
        : null,
      ready
        ? h(
            Section,
            {
              id: "ask",
              at: parts.ask,
              title: "Ask an agent",
              sub: "Open the room, type @ and the agent's name, then what you need. Some agents only do work for certain people.",
            },
            roster.agents.length > 6
              ? h("input", {
                  type: "search",
                  value: find,
                  onChange: (event) => setFind(event.target.value),
                  placeholder: "Name, or what you need",
                  "aria-label": "Find an agent by name or by what you need",
                  style: styles.input,
                })
              : null,
            h(Ask, { roster, find, focus: params.agent, onNote: setNote }),
          )
        : null,
      ready
        ? h("p", { style: styles.faint }, "You see only what is posted in rooms you have joined. From a direct message only reviews are listed: a question an agent asks you there stays in that chat.")
        : null,
    );
  }

  ctx.pages.register({
    id: PAGE_ID,
    title: "Agents",
    primary: true,
    route: {
      version: 1,
      validate: (params) =>
        !!params && typeof params === "object" && !Array.isArray(params) &&
        Object.entries(params).every(([key, value]) => (key === "agent" || key === "show") && typeof value === "string" && value.length <= 128),
    },
    component: AgentsPage,
  });

  // ---------- The Channels sidebar card ----------
  // Three rows at most, each a part of the page. On a host without sidebar cards the page is still in navigation.

  const sidebar = ctx.reflect.get("sidebarSections");
  if (sidebar && typeof sidebar.register === "function") {
    let cachedRows = [];
    const rowsNow = () => {
      const waiting = readWork().waiting.length;
      const next = [
        ...(waiting ? [{ id: "waiting", label: `Waiting on you (${waiting})` }] : []),
        { id: "work", label: "What agents did" },
        { id: "ask", label: "Ask an agent" },
      ];
      if (JSON.stringify(next) !== JSON.stringify(cachedRows)) cachedRows = next;
      return cachedRows;
    };
    const icon = h(
      "svg",
      { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
      h("rect", { x: 2.5, y: 5, width: 11, height: 8.5, rx: 2 }),
      h("path", { d: "M8 5V2.5" }),
      h("circle", { cx: 6, cy: 9.25, r: 0.75 }),
      h("circle", { cx: 10, cy: 9.25, r: 0.75 }),
    );
    try {
      const off = sidebar.register({
        version: 1,
        id: "community-agents",
        title: "Agents",
        icon,
        rows: { snapshot: rowsNow, subscribe: subscribeRoster },
        select: (row) => ({
          version: 1,
          kind: "page",
          pluginId: PLUGIN_ID,
          pageId: PAGE_ID,
          ...(row && row.id ? { route: { version: 1, params: { show: row.id } } } : {}),
        }),
      });
      if (typeof off === "function" && typeof ctx.effect === "function") ctx.effect(() => off);
    } catch {
      // The page is still in navigation.
    }
  }
}
