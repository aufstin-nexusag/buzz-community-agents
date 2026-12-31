// Reviews: a Buzz plugin. API v1 module: plain JS, no build, no imports, no
// network of its own. React comes from ctx.react.
//
// Ported from Black 4's Reviews (joeyblack4/black4-buzz, src/reviews at f6c77b8
// and the Zoom part of kit/buzz-ui.js from our fork's branch
// buzz-build/da333031), Apache-2.0. Changed: Black 4 keeps its review queue,
// captures and decisions on its own servers behind a sign-in; this copy has
// neither. A review here is one of two things:
//
// - posted: a message in a room, in the shape parsePost reads, from an account
//   in POSTERS, or from anybody else in the room when it mentions somebody. It
//   is answered from the message or on the page, and the answer is the
//   person's own reply in that message's thread. Until that reply has
//   arrived, the choice is also kept on this computer (localStorage).
// - filed: one line and one JSON comment in the #reviews canvas, added by an
//   agent with `buzz canvas set`. The decision is saved there, and also posted
//   in the agent's thread when the record names one.
//
// Kept from Black 4: deciding in the chat message, the side panel, an undo wait
// before anything is sent, several decisions at once with nothing ticked at the
// start, a decision covering only the version that was on screen, and answered
// work staying in view until its agent reports back. The screens are rewritten;
// the zoom is Black 4's kit Zoom, unchanged in behaviour. The formats are in the
// README.
export const inject = ["react", "pages", "panels", "conversation", "relay", "navigation"];

// ---------- Data: the reviews section (pure, so the self-check can run it) ----------

const BEGIN = "<!-- nexus.reviews v1 -->";
const END = "<!-- /nexus.reviews -->";
const ENTRY = "<!-- review-item ";
// What a filed record's status may be, and the words for every state a review can be in.
const STATUS_LABEL = { open: "Waiting", approved: "Approved", changes: "Changes asked" };
const LABEL = { ...STATUS_LABEL, rejected: "Rejected", answered: "Answered", withdrawn: "No longer needed" };
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const HEX = /^[0-9a-f]{64}$/;
const LINK_CHANNEL = /^[a-zA-Z0-9_-]{1,128}$/;

const httpsUrl = (value) => {
  if (typeof value !== "string" || value.length > 4096) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};
const shortText = (value, max) => typeof value === "string" && value.length <= max;
const escapeMarkdown = (value) => value.replace(/[\\`*_{}[\]<>#!|~]/g, "\\$&");

/** A review as filed, normalized, or null when it can't be shown safely. */
function cleanItem(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const title = typeof raw.title === "string" ? raw.title.trim().replace(/\s+/g, " ") : "";
  if (typeof raw.id !== "string" || !ID.test(raw.id) || !title || title.length > 160) return null;
  const kind = raw.kind === undefined ? "page" : raw.kind;
  const status = raw.status === undefined ? "open" : raw.status;
  if (!["page", "media"].includes(kind) || !Object.hasOwn(STATUS_LABEL, status)) return null;
  if (raw.now !== undefined && !httpsUrl(raw.now)) return null;
  if (raw.after !== undefined && !httpsUrl(raw.after)) return null;
  if (!raw.now && !raw.after) return null;
  if (raw.page !== undefined && !httpsUrl(raw.page)) return null;
  if (raw.note !== undefined && !shortText(raw.note, 1600)) return null;
  if (raw.by !== undefined && !shortText(raw.by, 80)) return null;
  if (raw.createdAt !== undefined && !Number.isFinite(raw.createdAt)) return null;
  const thread = raw.thread;
  if (
    thread !== undefined &&
    !(
      thread &&
      typeof thread.channel === "string" &&
      LINK_CHANNEL.test(thread.channel) &&
      typeof thread.id === "string" &&
      HEX.test(thread.id) &&
      (thread.root === undefined || (typeof thread.root === "string" && HEX.test(thread.root)))
    )
  )
    return null;
  const decision = raw.decision;
  if (
    decision !== undefined &&
    !(
      decision &&
      shortText(decision.by, 128) &&
      Number.isFinite(decision.at) &&
      (decision.comment === undefined || shortText(decision.comment, 1600))
    )
  )
    return null;
  // Unknown fields an agent added stay, so a decision never drops them.
  return { ...raw, title, kind, status };
}

// '-' is legal in URLs but not inside an HTML comment pair.
const recordLine = (item) => `${ENTRY}${encodeURIComponent(JSON.stringify(item)).replaceAll("-", "%2D")} -->`;
/** A rejected record keeps the status "changes" and says so in `decision.verdict`, so older copies of this plugin still read it. */
const filedStatus = (item) => (item.status === "changes" && item.decision && item.decision.verdict === "rejected" ? "rejected" : item.status);
const summaryLine = (item) =>
  `- **${LABEL[filedStatus(item)]}** · ${escapeMarkdown(item.title)}${item.by ? ` · ${escapeMarkdown(item.by)}` : ""}`;
const itemLines = (item) => [summaryLine(item), recordLine(item), ""];

/** A new section, for a canvas that has none. */
function renderSection(items) {
  return [
    BEGIN,
    "",
    "## Reviews",
    "",
    "Filed by agents for a person to decide. Decide them in the Reviews plugin; the lines below are its records.",
    "",
    ...items.flatMap(itemLines),
    END,
  ].join("\n");
}

/** { items, unreadable, missing, write } for a canvas. `write(items)` changes
 * only the record line of each readable review (and our summary line just above
 * it) and adds new reviews before the end marker: every other line, inside the
 * section or out, stays exactly as written. `unreadable` lists record lines it
 * couldn't read; they are left as they are. */
function parseReviews(content) {
  const all = typeof content === "string" ? content : "";
  const first = all.indexOf(BEGIN);
  const last = first === -1 ? -1 : all.indexOf(END, first);
  if (first === -1)
    return {
      items: [],
      unreadable: [],
      missing: true,
      write: (items) => `${all}${all ? "\n\n" : ""}${renderSection(items)}\n`,
    };
  if (last === -1)
    return { error: "The Reviews section in the #reviews canvas has no end marker. Restore its last good version from Canvas history." };
  const start = first + BEGIN.length;
  const lines = all.slice(start, last).split("\n");
  const items = [];
  const unreadable = [];
  const recordAt = new Map(); // line index -> review id
  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (!line.startsWith(ENTRY)) return;
    let item = null;
    if (line.endsWith("-->")) {
      const payload = line.slice(ENTRY.length, -3).trim();
      try {
        item = cleanItem(JSON.parse(payload.startsWith("{") ? payload : decodeURIComponent(payload)));
      } catch {
        item = null;
      }
    }
    if (!item || items.some((known) => known.id === item.id)) unreadable.push(line);
    else {
      recordAt.set(index, item.id);
      items.push(item);
    }
  });
  const write = (next) => {
    const byId = new Map(next.map((item) => [item.id, item]));
    const parsedById = new Map(items.map((item) => [item.id, item]));
    // Only a review the change replaced is rewritten (decide keeps the parsed object for the rest), keeping the
    // line's own indent and line ending.
    const changed = (id) => byId.has(id) && byId.get(id) !== parsedById.get(id);
    const keepShape = (raw, text) => `${raw.match(/^\s*/)[0]}${text}${raw.endsWith("\r") ? "\r" : ""}`;
    const out = lines.map((line, index) => {
      const id = recordAt.get(index);
      if (id !== undefined) return changed(id) ? keepShape(line, recordLine(byId.get(id))) : line;
      const below = recordAt.get(index + 1);
      // Our own summary line for that review, as it was; a person's note that only looks like one stays.
      return below !== undefined && changed(below) && line.trim() === summaryLine(parsedById.get(below))
        ? keepShape(line, summaryLine(byId.get(below)))
        : line;
    });
    const known = new Set(recordAt.values());
    const added = next.filter((item) => !known.has(item.id)).flatMap(itemLines);
    if (added.length) out.splice(out.length - (out[out.length - 1] === "" ? 1 : 0), 0, ...added);
    return all.slice(0, start) + out.join("\n") + all.slice(last);
  };
  return { items, unreadable, missing: false, write };
}

/** The change that records a decision on `id`, refused when someone else
 * decided it since it was read (`from` is the status the person saw). */
const decide = (id, from, status, decision) => (items) => {
  const current = items.find((item) => item.id === id);
  if (!current) throw new Error("That review is no longer in #reviews.");
  if (current.status !== from)
    throw new Error(`Someone else already marked this review ${LABEL[filedStatus(current)].toLowerCase()}.`);
  const next = { ...current, status };
  if (status === "open") delete next.decision;
  else next.decision = decision;
  return items.map((item) => (item.id === id ? next : item));
};

// ---------- Data: reviews posted in a room (pure) ----------

/** Our own posting accounts, posting directly or by one of their own Buzz workflows. They may change and close each other's
 * reviews. Everybody else may only change and close their own, and theirs say who asked. */
const POSTERS = new Set(["eea93d5cbc9ec6be2a40d178f71c56823400d88d24db789fe562afed29af4af1"]);
const REVIEW_TEXT = /^[\s*_#>]*(practice )?review for\b/i;
const CHANGES = "No, please change this first:";
const LONGEST = 20000; // A longer message from anybody else isn't read as a review.

const tagsOf = (event, name) => (event.tags || []).filter((tag) => tag[0] === name);
/** The root of the thread a message is in, or undefined for a top-level message. */
function rootOf(event) {
  const e = tagsOf(event, "e");
  const tag = e.find((one) => one[3] === "root") || e.find((one) => one[3] === "reply");
  return tag && HEX.test(tag[1]) ? tag[1] : undefined;
}
/** The account behind an event, or undefined. The community's relay signs a workflow's message and names its owner. In a message
 * the relay didn't sign a workflow tag is only a claim, so such a message is nobody's. */
function posterOf(event, relayAuthor) {
  if (POSTERS.has(event.pubkey)) return event.pubkey;
  if (!relayAuthor) return undefined;
  const owners = tagsOf(event, "buzz:workflow-owner");
  if (event.pubkey === relayAuthor) return owners.length === 1 && HEX.test(owners[0][1]) ? owners[0][1] : undefined;
  return owners.length || tagsOf(event, "buzz:workflow").length ? undefined : event.pubkey;
}
/** Whether two accounts are the same one, or both are ours. */
const sameSide = (a, b) => !!a && (a === b || (POSTERS.has(a) && POSTERS.has(b)));
/** The people a message mentions. A workflow's post carries its owner in a "p" tag marked "owner": a label, not a mention. */
const mentionedIn = (event) => [
  ...new Set(tagsOf(event, "p").filter((tag) => tag[3] !== "owner").map((tag) => String(tag[1]).toLowerCase()).filter((key) => HEX.test(key))),
];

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
  let kept = "", at = 0;
  for (const { from, to } of imagesIn(text)) {
    kept += text.slice(at, from);
    at = to;
  }
  return kept + text.slice(at);
}
const IMAGE_FILE = /\/media\/[0-9a-f]{64}\.(?:png|jpe?g|gif|webp|avif)$/i;
/** The pictures a post carries: its attachment tags, images in its text, and plain links to a picture in Buzz's own
 * storage. Only addresses are read here. mediaSrc decides which of them may load. */
function picturesOf(text, tags) {
  const found = new Map();
  const add = (address, alt) => {
    const url = httpsUrl(address) && new URL(address).href;
    const said = String(alt || "").replace(/\\([[\]])/g, "$1").replace(/\s+/g, " ").trim().slice(0, 300);
    if (url) found.set(url, (found.get(url) || "") || (/^(image|picture|photo|screenshot)?$/i.test(said) ? "" : said));
  };
  for (const tag of tags) {
    if (tag[0] !== "imeta") continue;
    const field = (name) => (tag.slice(1).find((one) => String(one).startsWith(`${name} `)) || "").slice(name.length + 1);
    if (field("m") ? field("m").startsWith("image/") : IMAGE_FILE.test(field("url"))) add(field("url"), field("alt"));
  }
  for (const { alt, url } of imagesIn(String(text))) add(url, alt);
  for (const [url] of String(text).matchAll(/https:\/\/[^\s<>()"]+/g)) if (IMAGE_FILE.test(url)) add(url);
  return [...found].slice(0, 6).map(([url, alt]) => ({ url, alt }));
}
/** The pictures named Now and After ("Now", or "Now: the old header") and the others, or null without one of each. */
function pairOf(pictures) {
  const now = pictures.find(({ alt }) => /^now\s*(:|$)/i.test(alt));
  const after = pictures.find(({ alt }) => /^after\s*(:|$)/i.test(alt));
  return now && after ? { now, after, rest: pictures.filter((one) => one !== now && one !== after) } : null;
}

/** A review post's parts, or null when the text isn't one:
 *   Review for <names>: <question>? Our read: <answer, why>.
 *   - Found: ... / - If yes: ... / - If no: ... / - If no answer by <day>: ...
 *   Reply yes or no in this thread.
 * A picture in the text is left out here (picturesOf). */
function parsePost(text) {
  const lines = withoutImages(String(text ?? "").replace(/\r/g, ""))
    .replace(/\*+/g, "")
    .split("\n")
    .map((line) => line.replace(/^[\s_#>]+/, "").trim())
    .filter(Boolean);
  const head = /^(practice )?review for ([^:]{1,300}):\s*(\S.*)$/i.exec(lines[0] || "");
  const asked = head && /^(.*?\?)(?=\s|$)\s*(?:our read:\s*)?(.*)$/i.exec(head[3]);
  if (!asked) return null;
  const rows = asked[2] ? [["Our read", asked[2]]] : [];
  for (const line of lines.slice(1)) {
    if (/^reply yes or no\b/i.test(line) || (/^https:\S+$/.test(line) && IMAGE_FILE.test(line))) continue;
    const row = /^(?:[-•]\s*)?(found|if yes|if no answer by [^:]{1,40}|if no answer|if no)\s*:\s*(\S.*)$/i.exec(line);
    if (row) rows.push([row[1][0].toUpperCase() + row[1].slice(1), row[2]]);
    else if (rows.length) rows[rows.length - 1][1] += `\n${line}`;
    else rows.push(["Note", line]);
  }
  return { practice: !!head[1], who: head[2].trim(), question: asked[1], rows };
}

/** A person's answer as the reply they post. The words after a yes or no are for the agent to read in the thread. */
const answerText = (verdict, comment) =>
  verdict === "changes"
    ? `${CHANGES} ${comment}`
    : verdict === "approved"
      ? comment ? `Yes. Note: ${comment}` : "Yes."
      : comment ? `No. Reason: ${comment}` : "No.";
/** { verdict, comment } for a reply that is plainly an answer. Anything else ("yes but ...") is null: it stays a reply for
 * the agent to read and is never shown as a decision. */
function readAnswer(text) {
  const said = String(text ?? "").trim();
  if (said.toLowerCase().startsWith(CHANGES.toLowerCase())) return { verdict: "changes", comment: said.slice(CHANGES.length).trim() };
  const noted = /^(?:(yes)\. note|no\. reason): ([\s\S]+)$/i.exec(said);
  if (noted) return { verdict: noted[1] ? "approved" : "rejected", comment: noted[2].trim() };
  const word = said.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, " ").trim();
  if (/^(yes|yep|yeah|y)$/.test(word)) return { verdict: "approved" };
  return /^(no|nope|n)$/.test(word) ? { verdict: "rejected" } : null;
}
/** The last word of whoever posted the review: "Reviewed by <name>, <date>: ..." or "No longer needed: ...". */
function closingOf(text) {
  const said = String(text ?? "").replace(/\*+/g, "").replace(/^[\s_#>]+/, "").trim();
  if (/^reviewed by\b/i.test(said)) return { text: said };
  return /^no longer needed\b/i.test(said) ? { text: said, withdrawn: true } : null;
}

/** Whether `event` is a posted review: top level, in one room, in the review shape, and from our account. Anybody else's has to
 * mention somebody too, may name no other message in an "e" tag, however malformed, and may not be a quote. */
function isPost(event, relayAuthor) {
  if (!event || event.kind !== 9 || !REVIEW_TEXT.test(event.content) || rootOf(event) || tagsOf(event, "h").length !== 1) return false;
  const by = posterOf(event, relayAuthor);
  if (!by || POSTERS.has(by)) return !!by;
  return mentionedIn(event).length > 0 && !tagsOf(event, "e").length && event.content.length <= LONGEST && !/^\s*>/.test(event.content);
}

/** Where a posted review stands, or null when it was deleted or is no review any more. `about(id)` gives the events that
 * name an event, and `ownerOf(key)` the owner Buzz verified for an agent. Only a reply by someone the review mentions can
 * answer it. */
function readPosted(event, about, relayAuthor, ownerOf) {
  const oldest = (a, b) => a.created_at - b.created_at || b.id.localeCompare(a.id);
  const by = posterOf(event, relayAuthor);
  const ours = POSTERS.has(by);
  const mayChange = (change, target) => change.pubkey === target.pubkey || sameSide(change.pubkey, posterOf(target, relayAuthor));
  // Buzz shows the edits that an agent's verified owner makes to its messages, so they count here. Never for our own accounts.
  const owner = (!ours && event.pubkey === by && ownerOf && ownerOf(by)) || "";
  const byOwner = (change, target) => target === event && !!owner && change.pubkey === owner && tagsOf(change, "h").some((tag) => tag[1] === tagsOf(event, "h")[0][1]);
  /** An event's last edits by its author, newest first, or null once deleted. Buzz folds edits and deletions the same way. */
  const editsOf = (target) => {
    const changes = about(target.id);
    const gone = (c) =>
      ((c.kind === 5 || c.kind === 9005) && mayChange(c, target)) || (c.kind === 5 && tagsOf(c, "k").some((tag) => tag[1] === "9"));
    if (changes.some(gone)) return null;
    return changes.filter((c) => c.kind === 40003 && (mayChange(c, target) || byOwner(c, target))).sort(oldest).reverse();
  };
  const textNow = (target) => {
    const edits = editsOf(target);
    return edits && String((edits[0] || target).content);
  };
  let edits = editsOf(event);
  if (!edits) return null;
  let text = textNow(event);
  let closed = closingOf(text);
  const parse = (words) => (ours || words.length <= LONGEST ? parsePost(words) : null);
  let parts = parse(text) || (closed && parse(event.content));
  if (!parts) return null;
  const editedAt = edits.length ? edits[0].created_at : 0;
  const people = mentionedIn(event);
  let answer = null;
  let answeredAt = 0; // When the answer got its present words.
  let remark = null;
  let unsent = null;
  for (const reply of about(event.id).filter((e) => e.kind === 9 && rootOf(e) === event.id).sort(oldest)) {
    const said = textNow(reply);
    if (said === null) continue;
    const closing = sameSide(posterOf(reply, relayAuthor), by) ? closingOf(said) : null;
    if (closing) closed = closing;
    else if (people.includes(reply.pubkey)) {
      const read = readAnswer(said);
      // `delivery` is on the viewer's own outgoing replies only. Until the relay has one, it is no answer.
      if (["sending", "unknown", "failed"].includes(reply.delivery)) unsent = read ? { ...read, by: reply.pubkey, at: reply.created_at, id: reply.id, state: reply.delivery } : unsent;
      else if (!read) remark = remark || { by: reply.pubkey };
      // The first plain answer is the one that counts.
      else if (!answer) {
        answer = { ...read, by: reply.pubkey, at: reply.created_at, id: reply.id };
        answeredAt = (editsOf(reply)[0] || reply).created_at;
      }
    }
  }
  // Somebody else's review that was edited once it was answered stays on show as it was answered.
  const late = !ours && !!answer && editedAt >= answeredAt;
  const closedByEdit = !!closingOf(text);
  if (late) {
    const before = edits.filter((edit) => edit.created_at < answeredAt);
    const then = String((before[0] || event).content);
    const answered = parse(then);
    if (answered) [parts, text, edits] = [answered, then, before];
  }
  return {
    ...parts,
    id: event.id,
    channelId: tagsOf(event, "h")[0][1],
    at: event.created_at,
    by,
    ...(event.pubkey === by || ours ? {} : { workflow: true }),
    ...(late && !closedByEdit ? { editedAfter: true } : {}),
    text,
    // An edit brings its own attachments; one without any keeps the post's.
    pictures: picturesOf(text, (edits.find((edit) => tagsOf(edit, "imeta").length) || event).tags || []),
    editedAt,
    people,
    status: closed && closed.withdrawn ? "withdrawn" : answer ? answer.verdict : closed ? "answered" : "open",
    answer,
    closed,
    remark,
    unsent: answer && unsent && answer.by === unsent.by ? null : unsent,
  };
}

/** What a decision on a filed review says in its agent's thread. */
const filedText = (title, verdict, comment) =>
  `${{ approved: "Approved", changes: "Changes asked", rejected: "Rejected" }[verdict]}: ${escapeMarkdown(title)}.${comment ? ` ${comment}` : ""}`;

export const reviewsFormat = { BEGIN, END, ENTRY, POSTERS, cleanItem, parseReviews, renderSection, decide, parsePost, picturesOf, pairOf, answerText, readAnswer, isPost, readPosted, filedText };

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;
  const { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } = React;

  const CHANNEL_NAME = "reviews";
  const CHANNEL_DESCRIPTION =
    "Reviews. Agents file what they made here for a person to approve; the Reviews page keeps them in this channel's canvas.";
  const POLL_MS = 30000;
  const WRITER_ROLES = ["owner", "admin", "member"];
  const EMPTY_LIST = Object.freeze({ status: "idle", channels: Object.freeze([]) });
  const messageOf = (reason) => (reason && typeof reason.message === "string" ? reason.message : String(reason));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** Reads the newest canvas, applies `change` and saves the next revision.
   * Retries only a proven refusal: someone else saved first, or a save within
   * the same second (as the Team roadmap does). */
  async function writeReviews(canvas, channelId, change) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const head = await canvas.read(channelId);
      const parsed = parseReviews(head ? head.content : "");
      if (parsed.error) throw new Error(parsed.error);
      const content = parsed.write(change(parsed.items));
      if (head && content === head.content) return head;
      const sameSecond = head ? (head.created_at + 1) * 1000 - Date.now() : 0;
      if (sameSecond > 2200) throw new Error("The canvas clock is ahead. Try again in a moment.");
      if (sameSecond > 0) await sleep(sameSecond);
      try {
        return await canvas.save(channelId, content, head ? head.id : undefined, { preserveApproval: true });
      } catch (reason) {
        const said = messageOf(reason);
        const retry =
          (reason && reason.name === "CanvasConflictError") || said.startsWith("conflict:") || /wait a second/i.test(said);
        if (!retry || attempt === 3) throw reason;
        await sleep(250 + attempt * 250);
      }
    }
    throw new Error("The reviews kept changing while saving. Refresh and try again.");
  }

  // ---------- Channels (as the Team roadmap finds #roadmap) ----------

  const isHome = (channel) =>
    !!channel && typeof channel.name === "string" && channel.name.replace(/^#/, "").trim().toLowerCase() === CHANNEL_NAME;
  const joined = (channel, viewer) => {
    if (!channel || !viewer) return false;
    const membership = channel.viewerMembership;
    return membership
      ? membership.pubkey === viewer && membership.joined
      : Array.isArray(channel.members) && channel.members.includes(viewer);
  };
  const ordinary = (channel) =>
    !!channel &&
    typeof channel.id === "string" &&
    typeof channel.name === "string" &&
    !channel.archived &&
    !channel.hidden &&
    !channel.huddle &&
    (!channel.channelType || channel.channelType === "stream" || channel.channelType === "forum");
  const readOnlyChannel = (channel) =>
    !channel ||
    !!channel.archived ||
    !!channel.readOnly ||
    !!channel.cached ||
    (!!channel.viewerRole && !WRITER_ROLES.includes(channel.viewerRole));
  // The oldest wins, so everyone lands on the same channel if there are two.
  const pickHome = (candidates) =>
    candidates
      .filter(isHome)
      .sort((a, b) => (a.createdAt || Infinity) - (b.createdAt || Infinity) || a.id.localeCompare(b.id))[0];

  // ---------- Look ----------

  const styles = {
    page: {
      padding: "var(--space-panel-inset, 20px)",
      display: "flex",
      flexDirection: "column",
      gap: "var(--space-4, 16px)",
      minWidth: 0,
    },
    muted: { color: "var(--text-secondary)", margin: 0 },
    faint: { color: "var(--text-tertiary)", margin: 0 },
    danger: { color: "var(--text-danger)", margin: 0 },
    row: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-2, 8px)" },
    split: { display: "grid", gridTemplateColumns: "minmax(13rem, 17rem) minmax(0, 1fr)", gap: "var(--space-4, 16px)", alignItems: "start" },
    list: { display: "flex", flexDirection: "column", gap: "var(--space-1, 4px)", margin: 0, padding: 0, listStyle: "none" },
    listItem: (selected) => ({
      font: "inherit",
      textAlign: "start",
      width: "100%",
      cursor: "pointer",
      color: "var(--text-primary)",
      background: selected ? "var(--surface-selected, var(--surface-panel))" : "transparent",
      border: `1px solid ${selected ? "var(--border-prominent)" : "transparent"}`,
      borderRadius: "var(--radius-control, 10px)",
      padding: "var(--space-2, 8px) var(--space-3, 12px)",
      display: "flex",
      flexDirection: "column",
      gap: 2,
    }),
    pictures: { display: "flex", gap: "var(--space-3, 12px)", height: "min(34rem, 64vh)", minHeight: "14rem" },
    figure: {
      margin: 0,
      flex: "1 1 0",
      minWidth: 0,
      display: "flex",
      flexDirection: "column",
      border: "1px solid var(--border-standard, var(--border-primary))",
      borderRadius: "var(--radius-container, 12px)",
      overflow: "hidden",
    },
    caption: {
      padding: "var(--space-1, 4px) var(--space-3, 12px)",
      borderBottom: "1px solid var(--border-standard, var(--border-primary))",
      color: "var(--text-secondary)",
      fontSize: "0.8125rem",
    },
    frame: { flex: 1, minHeight: 0, display: "flex", background: "var(--surface-inset, var(--surface-panel))" },
    textarea: {
      font: "inherit",
      color: "var(--text-primary)",
      background: "var(--surface-panel)",
      border: "1px solid var(--border-prominent)",
      borderRadius: "var(--radius-control, 10px)",
      padding: "var(--space-2, 8px) var(--space-3, 12px)",
      width: "100%",
      boxSizing: "border-box",
      minHeight: "4rem",
      resize: "vertical",
    },
    stack: { display: "flex", flexDirection: "column", gap: "var(--space-3, 12px)", minWidth: 0 },
    card: {
      display: "flex",
      flexDirection: "column",
      gap: "var(--space-2, 8px)",
      border: "1px solid var(--border-standard, var(--border-primary))",
      borderRadius: "var(--radius-container, 12px)",
      padding: "var(--space-2, 8px) var(--space-3, 12px)",
      marginBlock: "var(--space-1, 4px)",
      maxWidth: "40rem",
    },
    field: {
      font: "inherit",
      color: "var(--text-primary)",
      background: "var(--surface-panel)",
      border: "1px solid var(--border-prominent)",
      borderRadius: "var(--radius-control, 10px)",
      padding: "2px var(--space-2, 8px)",
      maxWidth: "14rem",
    },
    thumb: {
      display: "block",
      width: "100%",
      padding: 0,
      cursor: "zoom-in",
      background: "var(--surface-inset, var(--surface-panel))",
      border: "1px solid var(--border-standard, var(--border-primary))",
      borderRadius: "var(--radius-container, 12px)",
      overflow: "hidden",
    },
    dialog: {
      display: "flex",
      flexDirection: "column",
      gap: "var(--space-2, 8px)",
      boxSizing: "border-box",
      width: "min(96vw, 80rem)",
      height: "92vh",
      maxWidth: "none",
      maxHeight: "none",
      padding: "var(--space-3, 12px)",
      color: "var(--text-primary)",
      background: "var(--surface-panel)",
      border: "1px solid var(--border-prominent)",
      borderRadius: "var(--radius-container, 12px)",
    },
    mark: { border: "1px solid var(--border-prominent)", borderRadius: "var(--radius-control, 10px)", padding: "0 6px", fontSize: "0.75rem" },
    linkButton: { font: "inherit", background: "none", border: 0, padding: 0, color: "var(--text-link)", textDecoration: "underline", cursor: "pointer" },
  };

  const fallbackButton = (props) =>
    h(
      "button",
      { type: "button", disabled: props.disabled || props.loading, onClick: props.onClick, title: props.title, "aria-label": props["aria-label"], "aria-pressed": props["aria-pressed"] },
      props.children,
    );
  const Button = (props) => h((ctx.reflect.get("ui") || {}).Button || fallbackButton, props);

  function relativeTime(seconds) {
    if (!Number.isFinite(seconds)) return "";
    const gap = Math.max(0, Date.now() / 1000 - seconds);
    if (gap < 60) return "just now";
    if (gap < 3600) return `${Math.floor(gap / 60)} min ago`;
    if (gap < 86400) return `${Math.floor(gap / 3600)} h ago`;
    return new Date(seconds * 1000).toLocaleDateString();
  }

  // ---------- Zoom (Black 4 kit Zoom, ported as is) ----------
  // `zoom` is { scale, x, y }: the size against the fitted picture and the point
  // of the picture at the view's middle, as fractions of its width and height,
  // so one zoom held above Now and After shows the same spot of each. null fits.

  const ZOOM_MIN = 0.5, ZOOM_MAX = 4, ZOOM_STEP = 1.25;
  const zoomScaled = (zoom, scale, x = zoom?.x ?? 0.5, y = zoom?.y ?? 0.5) => {
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale));
    if (Math.abs(next - 1) < 1e-9) return null;
    return next < 1 ? { scale: next, x: 0.5, y: 0.5 } : { scale: next, x, y };
  };
  /** One step by `factor` about the view's middle; a step across 100% stops on it. */
  const zoomStep = (zoom, factor) => {
    const from = zoom?.scale ?? 1;
    const to = from * factor;
    return zoomScaled(zoom, (from - 1) * (to - 1) < 0 ? 1 : to);
  };

  function Zoom({ src, alt, zoom, onZoom, ...image }) {
    const box = useRef(null);
    const img = useRef(null);
    const drag = useRef(null);
    const hand = useRef(onZoom);
    const shown = useRef({ scale: 1, x: 0.5, y: 0.5 });
    useLayoutEffect(() => {
      hand.current = onZoom;
    });
    /** Draws `z` at once, with no edge of the picture coming inside the view. */
    const place = (z) => {
      const view = box.current, pic = img.current;
      if (!view || !pic) return;
      const num = (value, or) => (Number.isFinite(value) ? value : or);
      const scale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, num(z?.scale, 1)));
      const natW = pic.naturalWidth, natH = pic.naturalHeight;
      const fit = natW && natH ? Math.min(1, view.clientWidth / natW, view.clientHeight / natH) : 0;
      const width = natW * fit, height = natH * fit;
      if (fit) {
        pic.style.width = `${width}px`;
        pic.style.height = `${height}px`;
      }
      const inside = (point, size, room) => (size <= room ? 0.5 : Math.min(1 - room / size / 2, Math.max(room / size / 2, point)));
      const x = inside(num(z?.x, 0.5), width * scale, view.clientWidth), y = inside(num(z?.y, 0.5), height * scale, view.clientHeight);
      shown.current = { scale, x, y };
      pic.style.transform = `scale(${scale}) translate(${(0.5 - x) * 100}%, ${(0.5 - y) * 100}%)`;
    };
    const wanted = useRef(zoom);
    const move = (z) => {
      place(z);
      wanted.current = z && { ...shown.current };
      hand.current?.(wanted.current);
    };
    useLayoutEffect(() => {
      wanted.current = zoom;
      place(zoom);
    }, [zoom, src]);
    useEffect(() => {
      drag.current = null;
    }, [src]);
    useLayoutEffect(() => {
      const view = box.current, pic = img.current;
      if (!view || !pic) return undefined;
      const redraw = () => place(wanted.current);
      const watch = typeof ResizeObserver === "function" ? new ResizeObserver(redraw) : null;
      watch?.observe(view);
      pic.addEventListener("load", redraw);
      return () => {
        watch?.disconnect();
        pic.removeEventListener("load", redraw);
      };
    }, [!!src]);
    // A native listener: React's wheel handler is passive, so it can't stop the page zooming.
    useEffect(() => {
      const view = box.current;
      if (!view) return undefined;
      const onWheel = (event) => {
        const z = shown.current, pic = img.current;
        const r = pic?.getBoundingClientRect();
        if (!r?.width || !r.height) return;
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.clientHeight : 1;
        const dx = event.deltaX * unit, dy = event.deltaY * unit;
        if (event.ctrlKey || event.metaKey) {
          const fx = (event.clientX - r.left) / r.width, fy = (event.clientY - r.top) / r.height;
          const raw = z.scale * Math.pow(1.0015, -dy);
          const scale = (z.scale - 1) * (raw - 1) < 0 ? 1 : raw;
          const k = z.scale / Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale));
          move(zoomScaled(z, scale, fx - (fx - z.x) * k, fy - (fy - z.y) * k));
        } else if (z.scale > 1) {
          move({ ...z, x: z.x + dx / r.width, y: z.y + dy / r.height });
          // At the picture's edge the scroll goes on to the page.
          if (shown.current.x === z.x && shown.current.y === z.y) return;
        } else return;
        event.preventDefault();
      };
      view.addEventListener("wheel", onWheel, { passive: false });
      return () => view.removeEventListener("wheel", onWheel);
    }, [!!src]);
    const zoomed = (zoom?.scale ?? 1) > 1;
    const endDrag = (event) => {
      if (drag.current?.id === event.pointerId) drag.current = null;
    };
    return h(
      "div",
      {
        ref: box,
        style: { position: "relative", flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden", touchAction: zoomed ? "none" : "auto", cursor: zoomed ? "grab" : "default" },
        onPointerDown: (event) => {
          if (event.button !== 0 || !event.isPrimary || shown.current.scale <= 1 || !img.current) return;
          const r = img.current.getBoundingClientRect();
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, from: shown.current, width: r.width, height: r.height };
          event.currentTarget.setPointerCapture?.(event.pointerId);
        },
        onPointerMove: (event) => {
          const d = drag.current;
          if (d?.id !== event.pointerId) return;
          if (shown.current.scale !== d.from.scale) {
            drag.current = null;
            return;
          }
          move({ ...d.from, x: d.from.x - (event.clientX - d.x) / d.width, y: d.from.y - (event.clientY - d.y) / d.height });
        },
        onPointerUp: endDrag,
        onPointerCancel: endDrag,
        onLostPointerCapture: endDrag,
      },
      h(
        "div",
        { style: { position: "absolute", inset: 0, display: "flex" } },
        h("img", {
          ...image,
          ref: img,
          src,
          alt,
          draggable: false,
          style: { display: "block", maxWidth: "100%", maxHeight: "100%", objectFit: "contain", margin: "auto", transformOrigin: "50% 50%", userSelect: "none" },
        }),
      ),
    );
  }

  function ZoomControls({ zoom, onZoom }) {
    const scale = zoom?.scale ?? 1;
    return h(
      "span",
      { style: styles.row },
      h(Button, { variant: "ghost", size: "sm", "aria-label": "Zoom out", disabled: scale <= ZOOM_MIN, onClick: () => onZoom(zoomStep(zoom, 1 / ZOOM_STEP)) }, "−"),
      h(
        "span",
        { title: "Ctrl+scroll on a picture zooms at the pointer; drag or scroll to move around", style: { minWidth: "2.75rem", textAlign: "center", fontVariantNumeric: "tabular-nums", ...styles.muted } },
        `${Math.round(scale * 100)}%`,
      ),
      h(Button, { variant: "ghost", size: "sm", "aria-label": "Zoom in", disabled: scale >= ZOOM_MAX, onClick: () => onZoom(zoomStep(zoom, ZOOM_STEP)) }, "+"),
      h(Button, { variant: "ghost", size: "sm", disabled: !zoom, onClick: () => onZoom(null) }, "Reset"),
    );
  }

  // ---------- State shared by the message card, the page and the side panel ----------

  const PLUGIN_ID = (ctx.pluginOwner && ctx.pluginOwner.id) || "nexus.reviews";
  const PANEL = "nexus-reviews:";
  const UNDO_MS = 8000; // Black 4's wait before a decision is sent
  const MINE_DAYS = 45, ROOM_DAYS = 14, PAGE = 500, MAX_PAGES = 8;
  const FOLLOWED = 150; // Reviews whose answers are followed as they come in; answers to older ones are read once.
  const MINE = 200, LATE_MS = 15000;
  const ANYONE_PAGES = 2; // How far back everybody's messages to the viewer are read, in pages, when there are more than MINE.
  // Seconds after which Buzz won't resend a message, and after which the relay refuses it as too old (15 minutes, with room
  // for a wrong clock). Until then an unconfirmed answer can still arrive, so no different one is taken.
  const RESEND = 14 * 60, GONE = 20 * 60;
  const nowSeconds = () => Math.floor(Date.now() / 1000);

  let version = 0;
  const watchers = new Set();
  const changed = () => {
    version += 1;
    for (const watcher of [...watchers]) watcher();
  };
  const watch = (watcher) => {
    watchers.add(watcher);
    return () => watchers.delete(watcher);
  };
  const useShared = () => useSyncExternalStore(watch, () => version);

  const roomOf = (session, viewer, channelId) => {
    const list = session && session.channels && session.channels.list ? session.channels.list().channels || [] : [];
    const channel = list.find((one) => one.id === channelId);
    return channel && !channel.archived && joined(channel, viewer) ? channel : null;
  };
  const roomName = (channel) => (channel.hidden || channel.channelType === "dm" ? "Direct message" : `#${String(channel.name || "").replace(/^#/, "")}`);

  // Posted reviews. Everything is read with the viewer's own session, and only what is in a room they are in is listed.
  // Nothing here posts except sendAnswer, which only a decision's undo wait calls, and sendSame, which only a button calls.
  const posted = { live: null, items: [], held: null };
  /** What was on screen: the text and which pictures. A decision covers that only. */
  const shownOf = (item) => [item.text, ...item.pictures.map((picture) => picture.url).sort()].join("\n");

  function readPostedNow() {
    const live = posted.live;
    if (!live) return void (posted.items = []);
    const index = new Map();
    for (const event of live.events.values())
      for (const id of new Set(tagsOf(event, "e").map((tag) => tag[1]))) index.set(id, [...(index.get(id) || []), event]);
    const about = (id) => index.get(id) || [];
    live.about = about;
    posted.items = [...live.posts.values()]
      .flatMap((event) => {
        const channel = roomOf(live.session, live.viewer, tagsOf(event, "h")[0][1]);
        const item = channel && readPosted(event, about, live.relayAuthor, ownerOf);
        if (!item) return [];
        let { unsent } = item;
        const note = live.notes[event.id];
        // Handed to Buzz, yet neither in the thread nor among Buzz's own unsent messages: not known to have arrived.
        if (!unsent && note && note.sent && !arrived(live, note.sent) && !(item.answer && item.answer.by === live.viewer)) unsent = { verdict: note.verdict, comment: note.comment, by: live.viewer, at: note.at / 1000, id: note.sent, state: "unknown" };
        if (unsent && unsent.state === "sending" && live.late.has(unsent.id)) unsent = { ...unsent, state: "unknown" };
        return [{ ...item, unsent, channel, checked: live.checked.has(event.id), unread: live.unread.has(event.id), mine: item.people.includes(live.viewer) }];
      })
      .sort((a, b) => b.at - a.at);
  }
  const tellPosted = () => {
    readPostedNow();
    settle();
    changed();
    const live = posted.live;
    if (!live) return;
    // An answer nobody confirmed is looked for in the thread once by itself. That only reads.
    for (const item of posted.items)
      if (item.unsent && item.unsent.state === "unknown" && !live.looked.has(item.unsent.id)) {
        live.looked.add(item.unsent.id);
        // Shows Undo once it can't arrive any more.
        setTimeout(() => posted.live === live && tellPosted(), Math.max(0, (item.unsent.at + GONE - nowSeconds()) * 1000) + 1000);
        void lookFor(live, item).catch(() => {});
      }
  };

  function takeEvents(live, events) {
    let found = false;
    for (const event of events || []) {
      if (!event || !HEX.test(event.id)) continue;
      if (isPost(event, live.relayAuthor)) {
        const known = live.posts.get(event.id);
        if (!known || known.fromMessage) live.posts.set(event.id, event);
        found = found || !known;
      } else if (live.posts.size && tagsOf(event, "e").length) live.events.set(event.id, event.delivery && live.confirmed.has(event.id) ? { ...event, delivery: undefined } : event);
    }
    return found;
  }
  const dropView = (view) => {
    if (!view) return;
    view.off();
    if (view.dispose) view.dispose();
  };
  function openView(live, filters, onEvents) {
    let view;
    try {
      view = live.session.observe(filters);
    } catch {
      return null; // Buzz has no room for another view; the next change tries again.
    }
    const read = () => posted.live === live && onEvents(view.snapshot().events);
    const off = view.subscribe(read);
    return { off, read, events: () => view.snapshot().events, dispose: () => view.dispose(), refresh: () => Promise.resolve(view.refresh()).catch(() => {}) };
  }

  /** Follows the replies, edits and deletions of the newest reviews, and the edits and deletions of their answers. The
   * others are read once, and again on Refresh. */
  function follow(live) {
    const all = [...live.posts.values()].sort((a, b) => b.created_at - a.created_at).map((event) => event.id);
    // One the viewer is answering is always followed, however old, so its delivery shows.
    const outbox = live.session.outbox;
    const own = outbox && outbox.snapshot ? outbox.snapshot().map((one) => rootOf(one.event)).filter((id) => live.posts.has(id)) : [];
    const ids = [...new Set([...all.slice(0, FOLLOWED), ...live.answering, ...own])];
    const rest = all.filter((id) => !ids.includes(id) && !live.rested.has(id));
    for (const id of rest) live.rested.add(id);
    void (async () => {
      while (rest.length && posted.live === live) await readAnswers(live, rest.splice(0, FOLLOWED));
    })();
    const answers = posted.items.flatMap((item) => (item.answer && ids.includes(item.id) ? [item.answer.id] : []));
    const key = [...ids, "", ...answers].sort().join(",");
    if (!ids.length || key === live.followed) return;
    live.followed = key;
    dropView(live.replies);
    live.replies = openView(
      live,
      [
        { kinds: [9], "#e": ids, limit: PAGE },
        { kinds: [5, 9005, 40003], "#e": [...ids, ...answers], limit: PAGE },
      ],
      (events) => {
        // An unsent reply the person discarded is gone from the view, so it goes here too.
        const here = new Set(events.map((event) => event.id));
        for (const [id, event] of live.events) if (event.delivery && !here.has(id)) live.events.delete(id);
        takeEvents(live, events);
        tellPosted();
        follow(live);
        // As many events as a page holds: some may be missing, so read them in smaller parts.
        if (events.length >= PAGE && live.full !== key) {
          live.full = key;
          void readAnswers(live, ids);
        }
      },
    );
    if (!live.replies) {
      // sendAnswer reads the thread before it posts, so the buttons can still work.
      for (const id of ids) live.checked.add(id);
      return void (live.followed = "");
    }
    const view = live.replies;
    view.read();
    // Also when the read failed: sendAnswer reads the thread again before it posts.
    void view.refresh().then(() => {
      if (posted.live !== live || live.replies !== view) return;
      for (const id of ids) live.checked.add(id);
      tellPosted();
    });
  }
  /** Reads the answers to `ids` once, with their edits and deletions, in halves when a page is full. */
  async function readAnswers(live, ids) {
    let events = null;
    try {
      const signal = AbortSignal.timeout(15000);
      events = await live.session.readRemote([{ kinds: [9], "#e": ids, limit: PAGE }, { kinds: [5, 9005, 40003], "#e": ids, limit: PAGE }], { signal });
      if (events.length >= PAGE && ids.length > 1) {
        const half = Math.ceil(ids.length / 2);
        await readAnswers(live, ids.slice(0, half));
        return void (await readAnswers(live, ids.slice(half)));
      }
      const replies = events.filter((event) => event.kind === 9).map((event) => event.id);
      if (replies.length) events = [...events, ...(await live.session.readRemote([{ kinds: [5, 9005, 40003], "#e": replies, limit: PAGE }], { signal }))];
    } catch {
      // Still answerable: sendAnswer reads the thread itself before it posts. The review says its answers didn't load.
    }
    if (posted.live !== live) return;
    for (const id of ids) {
      live.checked.add(id);
      if (events) live.unread.delete(id);
      else live.unread.add(id);
    }
    takeEvents(live, events);
    tellPosted();
  }
  const learn = (live, events) => {
    // Of everybody else's messages only the reviews are kept.
    const kept = (events || []).filter((event) => event && (live.authors.includes(event.pubkey) || isPost(event, live.relayAuthor)));
    if (posted.live !== live || !takeEvents(live, kept)) return;
    tellPosted();
    follow(live);
    const posts = [...live.posts.values()];
    const people = [...new Set([...posts.flatMap((event) => tagsOf(event, "p").map((tag) => tag[1])), ...posts.map((event) => posterOf(event, live.relayAuthor))])].slice(0, 100);
    if (live.session.profiles && live.session.profiles.ensure) void Promise.resolve(live.session.profiles.ensure(people)).catch(() => {});
    loadNames(live);
  };
  /** Loads, once each, the profiles that tell who posted somebody else's review: an agent's verified owner, and those the
   * poster's name is compared with, which are our own accounts' and those of the people in the room. */
  function loadNames(live) {
    const { profiles } = live.session;
    const theirs = posted.items.filter((item) => !POSTERS.has(item.by));
    if (!theirs.length || !profiles || !profiles.ensure) return;
    const rooms = [...new Set(theirs.map((item) => item.channel))];
    const keys = [...theirs.map((item) => ownerOf(item.by)), ...POSTERS, ...rooms.flatMap((room) => (room.members || []).slice(0, 200))];
    const wanted = [...new Set(keys)].filter((key) => key && !live.named.has(key)).slice(0, 500);
    for (const key of wanted) live.named.add(key);
    if (wanted.length) void Promise.resolve(profiles.ensure(wanted, "background")).catch(() => {});
  }

  function closePosted() {
    const live = posted.live;
    if (!live) return changed();
    posted.held = { scope: live.scope, count: waitingCount(), ids: new Set(live.posts.keys()) };
    posted.live = null;
    // The open screen reads the canvas of the community that opens next.
    Object.assign(filed, { key: "", canvas: null, home: null, parsed: null, error: "", turn: filed.turn + 1 });
    dropView(live.fresh);
    dropView(live.replies);
    for (const off of live.offs) off();
    tellPosted();
  }
  function syncPosted() {
    let state = null;
    try {
      state = ctx.relay.snapshot();
    } catch {
      // The connection is going away.
    }
    const session = state && state.status === "ready" ? state.session : null;
    const viewer = session ? state.viewer || session.viewer : "";
    if (!session || typeof session.observe !== "function" || !HEX.test(viewer || "")) return closePosted();
    if (posted.live && posted.live.session === session && posted.live.viewer === viewer) return;
    closePosted();
    const scope = state.scope || `${state.origin || ""}:${viewer}`;
    const live = {
      session, viewer, scope, origin: state.origin || (state.scope ? state.scope.slice(0, -(viewer.length + 1)) : ""), relayAuthor: session.relayAuthor || "",
      posts: new Map(), events: new Map(), notes: readNotes(scope), followed: "", offs: [], rooms: { status: "idle" },
      // Review ids: answers read; that read failed; being answered here; read once.
      checked: new Set(), unread: new Set(), answering: new Set(), rested: new Set(),
      // Ids of the viewer's own replies: seen in the thread; sending for too long; looked for; not found.
      confirmed: new Set(), late: new Set(), looked: new Set(), missing: new Set(),
      // Other people's messages read as signed; profiles asked for; the posters' verified owners; answered without a mention.
      read: new Set(), named: new Set(), owners: "", untold: new Set(),
    };
    posted.live = live;
    const authors = [...new Set([...POSTERS, ...(live.relayAuthor ? [live.relayAuthor] : [])])];
    live.authors = authors;
    if (session.channels && session.channels.subscribeList) live.offs.push(session.channels.subscribeList(tellPosted));
    if (session.profiles && session.profiles.subscribe)
      live.offs.push(session.profiles.subscribe(() => {
        loadNames(live);
        const owners = [...live.posts.values()].map((event) => ownerOf(event.pubkey)).join();
        if (owners === live.owners) return changed();
        live.owners = owners;
        tellPosted();
      }));
    if (session.outbox && session.outbox.subscribe) live.offs.push(session.outbox.subscribe(() => posted.live === live && follow(live)));
    live.fresh = openView(
      live,
      [
        { kinds: [9], authors, "#p": [viewer], since: nowSeconds() - MINE_DAYS * 86400, limit: MINE },
        { kinds: [9], authors, since: nowSeconds() - 3600, limit: 100 },
        // Anybody's messages that mention the viewer, as Buzz's own inbox reads them: a teammate's review is among these.
        { kinds: [9], "#p": [viewer], since: nowSeconds() - MINE_DAYS * 86400, limit: MINE },
      ],
      (events) => learn(live, events),
    );
    if (live.fresh) {
      live.fresh.read();
      const { events } = live.fresh;
      void live.fresh.refresh().then(async () => {
        // More messages mention the viewer than one read holds: read the older ones too, everybody's not as far back as ours.
        const since = nowSeconds() - MINE_DAYS * 86400;
        const full = (match) => posted.live === live && events().filter(match).length >= MINE;
        if (full((event) => authors.includes(event.pubkey))) await readBack(live, { authors, "#p": [viewer] }, since);
        if (full((event) => tagsOf(event, "p").some((tag) => tag[1] === viewer))) await readBack(live, { "#p": [viewer] }, since, ANYONE_PAGES);
      }).catch(() => {});
    }
    tellPosted();
  }
  /** Reads the messages `filter` finds page by page, back to `since`, and returns how far it got. */
  async function readBack(live, filter, since, pages = MAX_PAGES) {
    const seen = new Set();
    let until;
    for (let page = 0; page < pages; page++) {
      const batch = await live.session.readRemote([{ kinds: [9], ...filter, since, limit: PAGE, ...(until ? { until } : {}) }]);
      if (posted.live !== live) return since;
      const before = seen.size;
      for (const event of batch) seen.add(event.id);
      learn(live, batch);
      if (batch.length < PAGE || seen.size === before) return since;
      until = Math.min(...batch.map((event) => event.created_at));
    }
    return until;
  }
  /** Older reviews for other people in the viewer's rooms, read once when somebody asks for everyone's. */
  async function readRooms() {
    const live = posted.live;
    if (!live || live.rooms.status === "loading" || live.rooms.status === "ready") return;
    live.rooms = { status: "loading" };
    changed();
    try {
      const rooms = (live.session.channels.list().channels || []).filter((channel) => joined(channel, live.viewer)).map((channel) => channel.id);
      const since = nowSeconds() - ROOM_DAYS * 86400;
      // Finding everybody else's would mean reading every message in every room, so only what Buzz holds already is looked
      // through. A view that is never refreshed asks the relay for nothing.
      const held = rooms.length ? openView(live, [{ kinds: [9], "#h": rooms, since, limit: PAGE }], () => {}) : null;
      if (held) learn(live, held.events());
      dropView(held);
      live.rooms = { status: "ready", since: rooms.length ? await readBack(live, { authors: live.authors, "#h": rooms }, since) : since };
    } catch (reason) {
      live.rooms = { status: "error", error: messageOf(reason) };
    }
    changed();
  }
  /** A review the viewer sees in a chat, so its card works without waiting for the page's own reads. */
  function noteMessage(message) {
    const live = posted.live;
    if (!live || live.posts.has(message.id)) return;
    const event = eventOf(message);
    if (event) return learn(live, [event]);
    if (live.read.has(message.id)) return;
    live.read.add(message.id);
    // Buzz's folded message doesn't show a false claim to a workflow, so somebody else's is read once as it was signed.
    const again = () => live.read.delete(message.id);
    void live.session.readRemote([{ kinds: [9], ids: [message.id], limit: 1 }], { signal: AbortSignal.timeout(15000) }).then((events) => (events.length ? learn(live, events) : again()), again);
  }
  /** Whether a message in a chat may be a review: our own, or somebody else's that has arrived, is top level, has a review's
   * parts and mentions somebody. */
  const mayBeReview = (message) =>
    !!eventOf(message) ||
    (!message.threadRootId && !message.replyParentId && !!(message.mentions || []).length && !["sending", "unknown", "failed"].includes(message.delivery) && message.content.length <= LONGEST && !!parsePost(message.sourceContent || message.content));
  /** Buzz's folded message from our own account as the event isPost reads: `workflowOwnerId` is Buzz's own check of the
   * relay's signature. */
  function eventOf(message) {
    const author = POSTERS.has(message.workflowOwnerId) ? message.workflowOwnerId : message.signerId ? "" : message.authorId;
    if (message.threadRootId || message.replyParentId || !POSTERS.has(author)) return null;
    const mentions = (message.mentions || []).filter((key) => !message.workflowOwnerId || key !== message.workflowOwnerId);
    // Buzz takes pictures out of `content`; `sourceContent` is the text as posted, which later reads are compared with.
    const files = (message.attachments || []).filter((file) => file.kind === "image").map((file) => ["imeta", `url ${file.url}`, `m ${file.mime || "image/*"}`]);
    return { id: message.id, kind: 9, pubkey: author, created_at: message.createdAt, content: message.sourceContent || message.content, tags: [["h", message.channelId], ...mentions.map((key) => ["p", key]), ...files], fromMessage: true };
  }

  const profileOf = (pubkey) => {
    const live = posted.live;
    return (live && live.session.profiles && live.session.profiles.snapshot && live.session.profiles.snapshot().get(pubkey)) || {};
  };
  const realName = (pubkey) => profileOf(pubkey).name || `${String(pubkey).slice(0, 8)}…`;
  const nameOf = (pubkey) => (posted.live && pubkey === posted.live.viewer ? "you" : realName(pubkey));
  /** The owner Buzz itself verified for an agent, or "". An owner that a profile only names is not used. */
  const ownerOf = (pubkey) => {
    const profiles = posted.live && posted.live.session.profiles;
    return (profiles && profiles.owner && profiles.owner(pubkey)) || "";
  };
  // A name is whatever its owner typed. Two are taken for the same whatever their case, spaces, accents, signs, a key in
  // brackets at the end, and 1 for l or 0 for o.
  const TURNS = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}\p{Default_Ignorable_Code_Point}]/gu; // Signs that turn or break the line, or show nothing. No name shows them.
  const plainName = (name) => String(name).replace(TURNS, "").slice(0, 200).normalize("NFKD").toLowerCase().replace(/\([0-9a-f]{4,}\.*\)?\s*$/, "").replace(/[^\p{L}\p{N}]+/gu, "").replace(/[1i]/g, "l").replace(/0/g, "o");
  const OURS = ["you", "your", "theagent", "anagent"].map(plainName); // What this page calls the reader and an agent.
  const names = { of: null, count: new Map() }; // How many known accounts have each name.
  /** Whether a name alone could be taken for somebody else, for one of our own words, or for a line about an agent. */
  function unclear(pubkey) {
    const { name } = profileOf(pubkey);
    if (!name) return false;
    const known = posted.live.session.profiles.snapshot();
    if (names.of !== known) {
      Object.assign(names, { of: known, count: new Map() });
      for (const profile of known.values()) if (profile.name) names.count.set(plainName(profile.name), (names.count.get(plainName(profile.name)) || 0) + 1);
    }
    const plain = plainName(name);
    if (!plain || names.count.get(plain) > 1 || OURS.includes(plain)) return true;
    // A name too long to show whole, or one with other letters among its a to z, such as a Greek o.
    const bare = name.replace(TURNS, "");
    if (bare.length > 60 || (/\p{Script=Latin}/u.test(name) && /[^\P{L}a-z\u00df\u00e6\u00f0\u00f8\u00fe\u0111\u0142\u0153]/u.test(bare.normalize("NFKD").toLowerCase()))) return true;
    // Nor may a name look as if it showed a key. A key can't be typed without a digit or seven letters from a to f, and
    // square brackets or the word "key" would announce one.
    if (/[\p{N}\[\]]|[a-f]{7}|(?:^|\P{L})k\P{L}*e\P{L}*y(?!\p{L})/u.test(shortName(pubkey).normalize("NFKD").toLowerCase())) return true;
    return /agent|workflow/.test(plain) && !ownerOf(pubkey);
  }
  const keyOf = (pubkey) => pubkey.slice(0, 8);
  /** A name without signs that turn or break the line around it, and not too long for one. */
  const shortName = (pubkey) => {
    const name = realName(pubkey).replace(TURNS, "");
    return name.length > 60 ? `${name.slice(0, 59)}…` : name;
  };
  const clearName = (pubkey) => `${shortName(pubkey)}${unclear(pubkey) ? ` (${keyOf(pubkey)})` : ""}`;
  /** "Asked by ..." for a review that isn't from our own accounts, or null. Every name is Buzz's own, never one from the text.
   * What this page says about the account is in a frame, which a name can't draw. */
  function askedBy(item) {
    if (POSTERS.has(item.by)) return null;
    const { viewer } = posted.live;
    const mark = (text, title) => h("span", { style: styles.mark, title }, text);
    const me = item.by === viewer;
    const owner = ownerOf(item.by);
    const agent = owner ? `${owner === viewer ? "your" : `${clearName(owner)}'s`} agent` : profileOf(item.by).isAgent ? "an agent" : "";
    const parts = ["Asked by ", me ? (item.workflow ? "your" : "you") : h("bdi", null, shortName(item.by))];
    if (item.workflow) parts.push(me ? " " : "'s ", mark("workflow"));
    else if (agent) parts.push(", ", mark(agent));
    if (!me && unclear(item.by)) parts.push(", ", mark(`key ${keyOf(item.by)}`, "The start of this account's key, because its name could be taken for somebody else's."));
    return h("span", null, ...parts);
  }
  /** Who a review is for: our own accounts' words, or for anybody else's the people it mentions, by Buzz's names. */
  const whoFor = (item) => (POSTERS.has(item.by) ? item.who : item.people.slice(0, 10).map(nameOf).join(", "));
  /** Whether a person asked, not an agent. A person doesn't report back in the thread, so theirs is done once answered. */
  const byPerson = (entry) => entry.source === "posted" && !POSTERS.has(entry.item.by) && !ownerOf(entry.item.by) && !profileOf(entry.item.by).isAgent;
  const asker = (entry) => (byPerson(entry) ? clearName(entry.item.by) : "the agent");
  /** Who an answer mentions, so they notice: whoever asked, unless they left the room. Our own accounts read the thread. */
  const toldOf = (item) => (POSTERS.has(item.by) || item.by === posted.live.viewer || (item.channel.members && !item.channel.members.includes(item.by)) ? [] : [item.by]);
  const sameSession = (session) => {
    if (!posted.live || posted.live.session !== session) throw new Error("Buzz reconnected or switched community, so nothing was sent. Decide it again.");
  };

  // Decisions not known to have arrived, kept on this computer so that closing Buzz can't lose one without a word:
  // { verdict, comment, shown, at, sent? }, where `sent` is the reply's id once Buzz has it. One is never sent from here.
  const NOTES = "nexus.reviews:unsent:";
  function readNotes(scope) {
    try {
      const saved = JSON.parse(localStorage.getItem(NOTES + scope) || "{}");
      const good = ([, one]) => one && Object.hasOwn(DOING, one.verdict) && typeof one.comment === "string" && typeof one.shown === "string" && Date.now() - one.at < MINE_DAYS * 86400000;
      return saved && typeof saved === "object" ? Object.fromEntries(Object.entries(saved).filter(good)) : {};
    } catch {
      return {};
    }
  }
  /** Keeps `note` for a review, or drops it when null. False when this computer can't keep it. */
  function keep(scope, key, note) {
    const live = posted.live && posted.live.scope === scope ? posted.live : null;
    if (live && note) live.notes[key] = note;
    else if (live) delete live.notes[key];
    try {
      const all = readNotes(scope);
      if (note) all[key] = note;
      else delete all[key];
      if (Object.keys(all).length) localStorage.setItem(NOTES + scope, JSON.stringify(all));
      else localStorage.removeItem(NOTES + scope);
      return true;
    } catch {
      return false;
    }
  }
  /** Drops the notes of answers that arrived, and shows the others as not sent. */
  function settle() {
    const live = posted.live;
    if (!live) return;
    for (const [key, note] of Object.entries(live.notes)) {
      const wait = waitOf(key);
      const isFiled = key.startsWith("filed:");
      const item = isFiled ? ((filed.parsed && filed.parsed.items) || []).find((one) => `filed:${one.id}` === key) : posted.items.find((one) => one.id === key);
      if (!item) continue;
      const mine = isFiled ? item.status !== "open" && item.decision && item.decision.by === live.viewer && item.decision.at * 1000 > note.at - 60000 : (note.sent && arrived(live, note.sent)) || (item.answer && item.answer.by === live.viewer && sameChoice(item.answer, note));
      if (mine) {
        keep(live.scope, key, null);
        if (wait && wait.phase === "failed" && !wait.saved) pending.delete(key);
        continue;
      }
      if (wait || (!isFiled && (item.unsent || !item.checked))) continue;
      const left = note.at + UNDO_MS + 2000 - Date.now();
      // Another Buzz window may still be counting down.
      if (left > 0) setTimeout(() => posted.live === live && tellPosted(), left);
      else pending.set(key, { scope: live.scope, verdict: note.verdict, comment: note.comment, shown: note.shown, phase: "failed", batch: { size: 1 }, error: item.status === "open" ? "Buzz closed or reconnected first." : "It was answered or closed first." });
    }
  }

  const canArrive = (unsent) => nowSeconds() < unsent.at + GONE;
  const goneAt = (unsent) => new Date((unsent.at + GONE) * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const arrived = (live, id) => live.confirmed.has(id) || (live.events.has(id) && !["sending", "unknown", "failed"].includes(live.events.get(id).delivery));
  /** Looks for the viewer's unconfirmed reply in the thread. Reads only. */
  async function lookFor(live, item) {
    const { id } = item.unsent;
    const events = await live.session.readRemote(
      [
        { kinds: [9], ids: [id], limit: 1 },
        { kinds: [9], "#e": [item.id], limit: PAGE },
        { kinds: [5, 9005, 40003], "#e": [item.id, id], limit: PAGE },
      ],
      { signal: AbortSignal.timeout(15000) },
    );
    sameSession(live.session);
    const found = events.some((event) => event.id === id);
    if (found) live.confirmed.add(id);
    else live.missing.add(id);
    takeEvents(live, events);
    tellPosted();
    return found;
  }
  /** Checks the thread again for an unconfirmed reply. Only when it isn't there is it sent again, as the very same signed
   * message: one the relay has already is not added twice. One too old for that becomes "Not sent", once it can't arrive. */
  async function sendSame(item, session) {
    sameSession(session);
    const live = posted.live;
    if (await lookFor(live, item)) return;
    const now = posted.items.find((one) => one.id === item.id);
    if (!now || now.status !== "open") return;
    const { unsent } = item;
    const { id } = unsent;
    const stale = shownOf(now) !== shownOf(item) || now.editedAt > unsent.at;
    const held = !!session.outbox && session.outbox.snapshot().some((one) => one.event.id === id);
    if (stale || !held || nowSeconds() > unsent.at + RESEND) {
      if (canArrive(unsent)) throw new Error(`${stale ? "The review changed since, so it wasn't sent again." : "Buzz can't send that message again."} You can answer again from ${goneAt(unsent)}.`);
      if (held) await session.outbox.dismiss(id);
      sameSession(session);
      live.events.delete(id);
      keep(live.scope, item.id, { verdict: unsent.verdict, comment: unsent.comment || "", shown: stale ? "" : shownOf(item), at: unsent.at * 1000 });
      throw new Error("It never reached the thread.");
    }
    live.late.delete(id);
    live.looked.delete(id);
    live.missing.delete(id);
    session.outbox.retry(id);
  }
  /** Takes back an answer that didn't arrive: Buzz won't send it any more. An unconfirmed one is looked for first. */
  async function dropUnsent(item, session) {
    sameSession(session);
    const { id, state } = item.unsent;
    if (item.status === "open" && state === "unknown" && (await lookFor(posted.live, item))) return;
    const { outbox } = session;
    if (outbox && outbox.snapshot().some((one) => one.event.id === id)) await outbox.dismiss(id);
    if (!posted.live || posted.live.session !== session) return;
    posted.live.events.delete(id);
    keep(posted.live.scope, item.id, null);
    tellPosted();
  }

  /** Posts the viewer's answer as their own reply in the review's thread, if the review still is what they saw. */
  async function sendAnswer(item, verdict, comment, session, instead) {
    sameSession(session);
    const live = posted.live;
    // Buzz refuses a mention in a room whose members it hasn't read, so they are read first.
    const { channelWrites } = session;
    if (toldOf(item).length && !item.channel.members && channelWrites && channelWrites.refreshMembership)
      await Promise.race([channelWrites.refreshMembership(item.channelId).catch(() => {}), sleep(5000)]);
    const events = await session.readRemote(
      [
        { kinds: [9], ids: [item.id], limit: 1 },
        { kinds: [9], "#e": [item.id], limit: PAGE },
        { kinds: [5, 9005, 40003], "#e": [item.id], limit: PAGE },
      ],
      { signal: AbortSignal.timeout(15000) },
    );
    sameSession(session);
    if (!events.some((event) => event.id === item.id)) throw new Error("That review is gone from the room.");
    takeEvents(live, events);
    tellPosted();
    const now = posted.items.find((one) => one.id === item.id);
    if (!now) throw new Error("That review is gone, or you left its room.");
    // Already there, for example from another computer: the answer on screen is the one in the thread.
    if (now.answer && now.answer.by === live.viewer) {
      if (sameChoice(now.answer, { verdict, comment })) return;
      throw new Error(`Your earlier answer is in the thread: ${choiceOf(now.answer)}. To change it, delete that reply, then answer again.`);
    }
    if (now.status !== "open") throw new Error(now.answer ? `Already answered by ${nameOf(now.answer.by)}. Nothing was sent.` : "That review is already closed. Nothing was sent.");
    if (shownOf(now) !== shownOf(item)) throw new Error("The review changed while you were deciding. Read it again; nothing was sent.");
    if (!now.mine || readOnlyChannel(now.channel)) throw new Error("You can't answer this review here.");
    // An earlier answer that never left is removed first, so only this one can arrive.
    if (instead) {
      await session.outbox.dismiss(instead);
      sameSession(session);
      live.events.delete(instead);
    }
    const content = answerText(verdict, comment);
    live.answering.add(now.id);
    // The mention is a tag only: the words stay a plain yes or no, which is what counts as an answer.
    const told = toldOf(now);
    let id;
    try {
      id = session.messages.reply(now.channelId, now.id, content, told);
    } catch (reason) {
      // Still no member list: the answer goes out without the mention, and the review says so.
      if (!told.length || now.channel.members) throw reason;
      id = session.messages.reply(now.channelId, now.id, content);
      live.untold.add(now.id);
    }
    const note = live.notes[now.id];
    if (note) keep(live.scope, now.id, { ...note, sent: id });
    // Shown as sending at once, so there is no moment in which it could be pressed again.
    if (!live.events.has(id)) live.events.set(id, { id, kind: 9, pubkey: live.viewer, created_at: nowSeconds(), content, tags: [["h", now.channelId], ["e", now.id, "", "reply"]], delivery: "sending" });
    // Buzz gives up after 10 seconds. If it says nothing at all, stop calling it "sending".
    setTimeout(() => {
      live.late.add(id);
      if (posted.live === live) tellPosted();
    }, LATE_MS);
    tellPosted();
    follow(live);
  }

  // Filed reviews: the #reviews canvas, one copy for every screen. Saves go one at a time, so they never race each other.
  const filed = { key: "", canvas: null, home: null, parsed: null, error: "", turn: 0 };
  let saving = Promise.resolve();
  async function loadFiled() {
    const { key, canvas, home } = filed;
    if (!canvas) return;
    const turn = ++filed.turn;
    const mineStill = () => filed.key === key && filed.turn === turn;
    try {
      const event = await canvas.read(home.id);
      if (!mineStill()) return;
      Object.assign(filed, { parsed: parseReviews(event ? event.content : ""), error: "" });
      settle();
    } catch (reason) {
      if (!mineStill()) return;
      filed.error = messageOf(reason);
    }
    changed();
  }
  function openFiled(key, canvas, home) {
    if (filed.key === key) return void (filed.home = home || filed.home);
    Object.assign(filed, { key, canvas, home, parsed: null, error: "", turn: filed.turn + 1 });
    changed();
    void loadFiled();
  }
  function saveFiled(change) {
    const { key, canvas, home } = filed;
    const job = saving.then(async () => {
      if (!canvas || filed.key !== key) throw new Error("Another community is open, so nothing was saved. Decide it again.");
      try {
        const event = await writeReviews(canvas, home.id, change);
        if (filed.key !== key) return;
        filed.turn += 1;
        filed.parsed = parseReviews(event ? event.content : "");
        changed();
      } catch (reason) {
        void loadFiled();
        throw reason;
      }
    });
    saving = job.catch(() => {});
    return job;
  }
  /** The room a filed review's thread is in, when the viewer can post there. */
  const threadRoom = (item) => {
    const live = posted.live;
    const channel = live && item.thread ? roomOf(live.session, live.viewer, item.thread.channel) : null;
    return channel && !readOnlyChannel(channel) ? channel : null;
  };
  async function sendFiled(item, verdict, comment, session) {
    sameSession(session);
    const { viewer, scope } = posted.live;
    const said = comment || (verdict === "rejected" ? "Rejected." : "");
    const decision = { by: viewer, at: nowSeconds(), ...(verdict === "rejected" ? { verdict } : {}), ...(said ? { comment: said } : {}) };
    await saveFiled((items) => {
      const next = decide(item.id, "open", verdict === "rejected" ? "changes" : verdict, decision)(items);
      if (JSON.stringify(items.find((one) => one.id === item.id)) !== JSON.stringify(item))
        throw new Error("The review changed while you were deciding. Read it again; nothing was saved.");
      return next;
    });
    keep(scope, `filed:${item.id}`, null);
    if (!threadRoom(item)) return;
    try {
      sameSession(session);
      const { channel, id } = item.thread;
      const [event] = await session.readRemote([{ kinds: [9, 40002], ids: [id], "#h": [channel], limit: 1 }], { signal: AbortSignal.timeout(15000) });
      if (!event || event.id !== id) throw new Error("the message it names wasn't found");
      sameSession(session);
      if (!threadRoom(item)) throw new Error("you left its room");
      // Only an agent is mentioned, which is what wakes a hosted one. A person in that thread isn't pinged.
      const profile = session.profiles.snapshot().get(event.pubkey);
      const agent = profile && profile.isAgent && (threadRoom(item).members || []).includes(event.pubkey) ? profile.name : "";
      session.messages.reply(channel, rootOf(event) || id, `${agent ? `@${agent} ` : ""}${filedText(item.title, verdict, comment)}`, agent ? [event.pubkey] : []);
    } catch (reason) {
      throw Object.assign(new Error(`Saved in #reviews, but its agent's thread wasn't told: ${messageOf(reason)}`), { saved: true });
    }
  }

  // Decisions waiting for Undo, being sent, or not sent. They live here, not in a screen, so leaving the page neither loses
  // nor repeats one.
  const pending = new Map(); // entry key -> { scope, verdict, comment, shown, phase: "undo" | "sending" | "failed", batch, error?, saved? }
  const waitOf = (key) => {
    const wait = pending.get(key);
    return wait && posted.live && wait.scope === posted.live.scope ? wait : undefined;
  };
  const busy = (key) => !!waitOf(key) && waitOf(key).phase !== "failed";
  /** `jobs`: [{ key, shown, run }]. One press, one wait and one Undo for all of them. Nothing is sent before the wait ends. */
  function propose(jobs, verdict, comment) {
    const { scope } = posted.live;
    const batch = { until: Date.now() + UNDO_MS, size: jobs.length };
    for (const { key, shown } of jobs) {
      pending.set(key, { scope, verdict, comment, shown, phase: "undo", batch });
      if (!keep(scope, key, { verdict, comment, shown, at: Date.now() })) batch.unkept = true;
    }
    batch.timer = setTimeout(() => {
      for (const { key, run } of jobs) if (pending.get(key) && pending.get(key).batch === batch) attempt(key, run);
    }, UNDO_MS);
    changed();
  }
  /** Runs one decision now. What fails stays in view as not sent, with the reason. */
  function attempt(key, run) {
    const wait = { ...pending.get(key), phase: "sending" };
    pending.set(key, wait);
    changed();
    const still = () => pending.get(key) === wait;
    run().then(
      () => still() && pending.delete(key),
      (reason) => still() && pending.set(key, { ...wait, phase: "failed", error: messageOf(reason), saved: !!(reason && reason.saved) }),
    ).then(tellPosted);
  }
  /** Takes decisions back that aren't being sent. */
  function undo(keys) {
    for (const key of keys)
      if (waitOf(key) && waitOf(key).phase !== "sending") {
        const { scope, saved } = waitOf(key);
        pending.delete(key);
        if (!saved) keep(scope, key, null);
      }
    changed();
  }

  /** Posted and filed reviews as one list. `shown` is the version on screen: a decision covers that one only. */
  function entriesNow() {
    const live = posted.live;
    const fromRooms = posted.items.map((item) => ({
      key: item.id, source: "posted", item, title: item.question[0].toUpperCase() + item.question.slice(1), room: roomName(item.channel), roomId: item.channelId, at: item.at,
      status: item.status, mine: item.mine, shown: shownOf(item),
      canAnswer: item.status === "open" && item.mine && item.checked && !item.unsent && !readOnlyChannel(item.channel),
      ask: (item.rows.find(([label]) => label === "If yes") || [])[1] || "",
      run: (verdict, comment, session, instead) => sendAnswer(item, verdict, comment, session, instead),
    }));
    const home = filed.home;
    const canWrite = !!home && !readOnlyChannel(home) && filed.canvas.available !== false;
    const fromCanvas = !live || !home || !filed.parsed || filed.parsed.error ? [] : filed.parsed.items.slice().reverse().map((item) => {
      const thread = item.thread ? roomOf(live.session, live.viewer, item.thread.channel) : null;
      return {
        key: `filed:${item.id}`, source: "filed", item, title: item.title, room: roomName(thread || home), roomId: (thread || home).id, at: item.createdAt,
        status: filedStatus(item), mine: true, shown: JSON.stringify(item), canAnswer: item.status === "open" && canWrite, canReopen: item.status !== "open" && canWrite, ask: "",
        run: (verdict, comment, session) => sendFiled(item, verdict, comment, session),
      };
    });
    return [...fromRooms, ...fromCanvas];
  }
  /** Which list an entry is in: to decide, answered with the agent still to report back, or done. */
  const laneOf = (entry) =>
    entry.status === "open" ? "open" : entry.source === "posted" && entry.item.answer && !entry.item.closed && !byPerson(entry) ? "follow" : "done";
  /** `instead`: the viewer's own reply that failed and that this one replaces. */
  function startDecision(entries, verdict, comment, instead) {
    const live = posted.live;
    if (!live) return;
    propose(entries.map((entry) => ({ key: entry.key, shown: entry.shown, run: () => entry.run(verdict, comment, live.session, instead) })), verdict, comment);
  }
  /** Reviews that wait for the viewer. One counts until its answer is known to have arrived. */
  const waitingCount = () => entriesNow().filter((entry) => entry.mine && entry.status === "open").length;
  /** "Not sent" and the like for the viewer's own answer to an entry, or "". */
  function trouble(entry) {
    const wait = waitOf(entry.key);
    if (wait && wait.phase !== "failed") return "";
    const unsent = entry.source === "posted" ? entry.item.unsent : null;
    if (unsent && unsent.state === "unknown") return "Couldn't confirm";
    if (unsent && unsent.state === "failed") return "Not sent";
    return wait ? (wait.saved ? "Agent not told" : "Not sent") : "";
  }

  // ---------- Deciding: the same controls in a message, on the page and in the side panel ----------

  const DOING = { approved: "Approving", changes: "Asking for changes", rejected: "Rejecting" };
  const CHOICE = { approved: "Approve", changes: "Request changes", rejected: "Reject" };
  const sameChoice = (a, b) => a.verdict === b.verdict && (a.comment || "") === (b.comment || "");
  const choiceOf = ({ verdict, comment }) => `${CHOICE[verdict]}${comment ? `, "${comment}"` : ""}`;
  const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

  /** Re-renders twice a second while a countdown shows. */
  function useCountdown(until) {
    const [, tick] = useState(0);
    useEffect(() => {
      if (!until) return undefined;
      const timer = setInterval(() => tick((n) => n + 1), 500);
      return () => clearInterval(timer);
    }, [until]);
    return until ? Math.max(1, Math.ceil((until - Date.now()) / 1000)) : 0;
  }

  /** Text with its https links made clickable. */
  const withLinks = (text) =>
    String(text)
      .split(/(https:\/\/[^\s<>()]*[^\s<>().,;:!?])/)
      .map((part, index) =>
        index % 2 && httpsUrl(part) ? h("a", { key: index, href: part, target: "_blank", rel: "noreferrer noopener", style: { color: "var(--text-link)" } }, part) : part,
      );

  function answerLine(entry) {
    const { item } = entry;
    const answer = entry.source === "posted" ? item.answer : entry.status === "open" ? null : item.decision;
    if (!answer) return entry.source === "posted" && item.closed ? item.closed.text : LABEL[entry.status];
    let line = `${LABEL[entry.status]} by ${nameOf(answer.by)} ${relativeTime(answer.at)}${answer.comment ? `: "${answer.comment}"` : "."}`;
    if (entry.source !== "posted") return line;
    if (item.editedAfter) line += ` Edited after this answer. What was answered: "${item.question}"`;
    if (posted.live.untold.has(item.id)) line += ` Buzz has no member list for this room, so ${clearName(item.by)} wasn't mentioned.`;
    return item.closed ? `${line}\n${item.closed.text}` : byPerson(entry) ? line : `${line} Waiting for the agent to report back in the thread.`;
  }

  /** `roomy`: the comment box is open from the start (page and panel); in a message it opens when it is needed. */
  // A new person gets a new one, so words typed by the last are gone.
  const Decide = (props) => h(DecideAs, { ...props, key: posted.live ? posted.live.scope : "" });
  function DecideAs({ entry, roomy }) {
    useShared();
    const [comment, setComment] = useState("");
    const [asking, setAsking] = useState(null);
    const [error, setError] = useState("");
    const wait = waitOf(entry.key);
    useEffect(() => {
      setComment((wait && wait.phase === "failed" && wait.comment) || "");
      setAsking(null);
      setError("");
    }, [entry.key, entry.shown]);
    const seconds = useCountdown(wait && wait.phase === "undo" ? wait.batch.until : 0);
    const small = (label, onClick, variant) => h(Button, { size: "sm", variant, onClick }, label);
    const note = (text, ...extra) => h("div", { role: "status", style: styles.row }, h("span", { style: styles.muted }, text), ...extra);
    const alert = (text, ...extra) => h("div", { role: "alert", style: styles.row }, h("span", { style: styles.danger }, text), ...extra);
    const takeBack = (choice, act) => () => {
      setComment(choice.comment || "");
      act();
    };

    if (!posted.live) return null;
    if (wait && wait.phase === "undo") return note(`${DOING[wait.verdict]} in ${seconds} s.${wait.batch.unkept ? " Keep Buzz open until then." : ""}`, small("Undo", takeBack(wait, () => undo([entry.key]))));
    if (wait && wait.phase === "sending") return note("Sending...");

    const { item } = entry;
    const isPosted = entry.source === "posted";
    const unsent = isPosted ? item.unsent : null;
    const { session } = posted.live;
    const thread = isPosted ? small("Open the thread", () => openThread(item), "ghost") : null;
    const why = wait ? ` ${wait.error}` : "";
    if (unsent) {
      const now = (run) => () => {
        pending.set(entry.key, { scope: posted.live.scope, verdict: unsent.verdict, comment: unsent.comment || "", shown: item.editedAt > unsent.at ? "" : entry.shown, batch: { size: 1 } });
        attempt(entry.key, run);
      };
      const drop = small("Undo", takeBack(unsent, now(() => dropUnsent(item, session))));
      if (unsent.state === "sending") return note("Sending...");
      if (entry.status !== "open") return alert(`Your own answer (${choiceOf(unsent)}) ${unsent.state === "failed" ? "wasn't sent" : "couldn't be confirmed"}.${why}`, small("Dismiss", now(() => dropUnsent(item, session)), "ghost"));
      const stale = item.editedAt > unsent.at;
      if (unsent.state === "unknown") {
        const late = canArrive(unsent);
        const missing = posted.live.missing.has(unsent.id);
        return alert(
          `Couldn't confirm that your answer arrived: ${choiceOf(unsent)}.${missing ? " It isn't in the thread yet." : ""}${why || (late ? ` It could still arrive and count, so a different answer has to wait until ${goneAt(unsent)}.` : "")}`,
          small(stale ? "Check the thread" : "Check and send again", now(() => sendSame(item, session))),
          late ? null : drop,
          thread,
        );
      }
      return alert(
        `Not sent: ${choiceOf(unsent)}.${stale ? " The review changed since, so read it again." : ""}${why}`,
        stale ? null : small("Send again", () => startDecision([entry], unsent.verdict, unsent.comment || "", unsent.id)),
        drop,
      );
    }
    let failed = null;
    if (wait) {
      const same = entry.canAnswer && wait.shown === entry.shown;
      const text = wait.saved ? wait.error : `Not sent: ${choiceOf(wait)}.${why}`;
      failed = alert(text, same ? small("Send again", () => startDecision([entry], wait.verdict, wait.comment)) : null, same ? small("Undo", takeBack(wait, () => undo([entry.key]))) : small("Dismiss", () => undo([entry.key]), "ghost"));
      if (same) return failed;
    }

    if (isPosted && entry.status === "open") {
      if (!item.mine) return h("p", { style: styles.faint }, item.people.length ? `Waiting for ${item.people.map(nameOf).join(" or ")} to answer.` : "This review mentions nobody, so only its thread can answer it.");
      if (!item.checked) return note("Checking for answers...", thread);
    }
    if (!entry.canAnswer) return failed;

    const press = (verdict) => {
      const said = comment.trim().slice(0, 1600);
      if (verdict !== "approved" && !said && asking !== verdict && !(roomy && verdict === "changes")) {
        setError("");
        return setAsking(verdict);
      }
      if (verdict === "changes" && !said) return setError(`Say what to change, so ${asker(entry)} knows.`);
      startDecision([entry], verdict, said);
    };
    const told = isPosted ? null : threadRoom(item);
    const where =
      entry.source === "posted"
        ? `Posts your answer as your own reply in this review's thread, ${toldOf(item).map((key) => `with a mention of ${clearName(key)}, `).join("")}after ${UNDO_MS / 1000} seconds to undo.`
        : told
          ? `Saved in ${roomName(filed.home)}, and posted as your own reply in the agent's thread in ${roomName(told)}.`
          : `Saved in ${roomName(filed.home)}. The agent reads it on its next run.`;
    return h(
      "div",
      { style: { display: "flex", flexDirection: "column", gap: "var(--space-2, 8px)" } },
      failed,
      item.unread ? note("Earlier answers didn't load. The thread is read again before yours is posted.", thread) : null,
      roomy || asking || comment
        ? h("textarea", {
            "aria-label": `Comment for ${asker(entry)}`,
            placeholder: asking === "rejected" ? "Why not? Optional; press Reject again to send" : asking === "changes" ? "What should change?" : `Comment for ${asker(entry)} (needed to request changes)`,
            value: comment,
            maxLength: 1600,
            onChange: (event) => setComment(event.target.value),
            style: styles.textarea,
          })
        : null,
      error ? h("p", { role: "alert", style: styles.danger }, error) : null,
      h(
        "div",
        { style: styles.row },
        h(Button, { size: roomy ? "md" : "sm", variant: "prominent", onClick: () => press("approved") }, "Approve"),
        h(Button, { size: roomy ? "md" : "sm", onClick: () => press("changes") }, "Request changes"),
        h(Button, { size: roomy ? "md" : "sm", onClick: () => press("rejected") }, "Reject"),
      ),
      h("p", { style: { ...styles.faint, fontSize: "0.8125rem" } }, where),
    );
  }

  // ---------- The card under a review's message ----------

  function openThread(item) {
    const { viewer, origin } = posted.live;
    void ctx.navigation.open({ version: 1, kind: "conversation", scope: { viewer, communityOrigin: origin }, channelId: item.channelId, messageId: item.id, threadRootId: item.id });
  }
  function openFull(key) {
    void ctx.navigation.open({ version: 1, kind: "page", pluginId: PLUGIN_ID, pageId: "reviews", route: { version: 1, params: { review: key } } });
  }

  /** No hooks and no subscription for a message that can't be a review. */
  function MessageCard(props) {
    const { message } = props;
    if (!message || typeof message.content !== "string" || !REVIEW_TEXT.test(message.content) || !mayBeReview(message)) return null;
    return h(ReviewCard, props);
  }
  function ReviewCard({ message, canOpen, open }) {
    useShared();
    useEffect(() => noteMessage(message), [message.id, posted.live]);
    const entry = entriesNow().find((one) => one.key === message.id);
    if (!posted.live) {
      // Only to the person who made it: another one may be connecting.
      const held = posted.held && ctx.relay.snapshot().scope === posted.held.scope ? posted.held : null;
      // Somebody else's message is known to be a review once it has been read.
      if (!eventOf(message) && !(held && held.ids.has(message.id))) return null;
      const note = held && readNotes(held.scope)[message.id];
      return h("p", { role: "status", style: styles.muted }, note && !note.sent ? `Not connected. Your answer (${choiceOf(note)}) hasn't been sent.` : "Not connected. You can answer this review once Buzz is back online.");
    }
    if (!entry) return null;
    const beside = `${PANEL}${entry.key}`;
    return h(
      "div",
      { role: "group", "aria-label": `Review: ${entry.title}`, style: styles.card },
      POSTERS.has(entry.item.by) ? null : h("p", { style: styles.faint }, askedBy(entry.item)),
      entry.status === "open"
        ? h(Decide, { entry, roomy: false })
        : h("p", { role: "status", style: { ...styles.muted, whiteSpace: "pre-wrap" } }, answerLine(entry).split("\n")[0]),
      entry.status !== "open" && trouble(entry) ? h(Decide, { entry, roomy: false }) : null,
      entry.status === "open" && entry.item.remark ? h("p", { style: styles.faint }, remarkLine(entry.item)) : null,
      h(
        "div",
        { style: styles.row },
        canOpen && canOpen(beside) ? h("button", { type: "button", style: styles.linkButton, onClick: () => open(beside) }, "Open beside the chat") : null,
        h("button", { type: "button", style: styles.linkButton, onClick: () => openFull(entry.key) }, "Open in Team reviews"),
      ),
    );
  }
  const remarkLine = (item) => `${nameOf(item.remark.by)} replied in the thread without a plain yes or no, so this is still open.`.replace(/^y/, "Y");

  // ---------- The page and the side panel ----------

  function useCommunity() {
    const state = useSyncExternalStore(ctx.relay.subscribe, ctx.relay.snapshot);
    const ready = state.status === "ready";
    const session = state.session;
    const viewer = state.viewer || (session && session.viewer) || "";
    const origin = state.origin || (state.scope && viewer ? state.scope.slice(0, -(viewer.length + 1)) : "");
    const channels = session && session.channels;
    const subscribeList = useCallback(
      (listener) => (channels && typeof channels.subscribeList === "function" ? channels.subscribeList(listener) : () => {}),
      [channels],
    );
    const readList = useCallback(() => (channels && typeof channels.list === "function" ? channels.list() : EMPTY_LIST), [channels]);
    const list = useSyncExternalStore(subscribeList, readList);
    useEffect(() => {
      if (ready && channels && typeof channels.ensureList === "function") channels.ensureList();
    }, [ready, channels]);
    const mine = useMemo(() => (list.channels || []).filter((channel) => ordinary(channel) && joined(channel, viewer)), [list, viewer]);
    const home = useMemo(() => pickHome(mine.filter((channel) => !channel.metadataPending)), [mine]);
    const open = useCallback(
      (target) => {
        if (!viewer || !origin) return;
        void ctx.navigation.open({ version: 1, kind: "conversation", scope: { viewer, communityOrigin: origin }, ...target });
      },
      [viewer, origin],
    );
    return { state, ready, session, viewer, channels, list, home, settling: !home && mine.some(isHome), open };
  }

  function ReviewsPage({ navigation }) {
    const target = navigation && navigation.target;
    const asked = target && target.route && target.route.params && typeof target.route.params.review === "string" ? target.route.params.review : "";
    return h("section", { style: styles.page, "aria-label": "Reviews" }, h(Reviews, { navigation, asked }));
  }
  function ReviewsPanel({ target, channelContext, context }) {
    const asked = String(target || "").slice(PANEL.length);
    const roomId = asked ? "" : (channelContext && channelContext.channelId) || (context && context.channelId) || "";
    return h("section", { style: styles.page, "aria-label": "Reviews" }, h(Reviews, { asked, roomId, compact: true }));
  }

  function Reviews(props) {
    const community = useCommunity();
    const { state, ready, session, list, home, settling } = community;
    const canvas = session && session.canvas;
    const key = ready && home && canvas ? `${state.scope}:${state.generation}:${home.id}` : "";
    useEffect(() => {
      openFiled(key, key ? canvas : null, key ? home : null);
    }, [key, canvas, home]);
    if (!ready)
      return h(
        "p",
        { role: "status", style: styles.muted },
        state.status === "error" ? `Can't reach the community right now${state.error ? `: ${state.error}` : ""}. Buzz keeps retrying.` : "Connecting to the community...",
      );
    const filedNote = home
      ? null
      : !canvas
        ? h("p", { style: styles.faint }, "This version of Buzz doesn't give plugins channel canvases, so filed reviews can't load.")
        : list.status === "error"
          ? h("p", { role: "alert", style: styles.danger }, `Channels didn't load: ${list.error || "unknown error"}.`)
          : list.status !== "ready" || settling
            ? h("p", { role: "status", style: styles.muted }, "Loading channels...")
            : h(MissingChannel, community);
    return h(Board, { ...props, ...community, filedNote, key: state.scope });
  }

  function MissingChannel({ session, channels, open }) {
    const [found, setFound] = useState({ status: "looking", channel: null });
    const [creating, setCreating] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => {
      if (!channels || typeof channels.searchPublic !== "function") {
        setFound({ status: "done", channel: null });
        return undefined;
      }
      const controller = new AbortController();
      Promise.resolve()
        .then(() => channels.searchPublic(CHANNEL_NAME, { exact: true, limit: 5, signal: controller.signal }))
        .then((result) => {
          if (!controller.signal.aborted) setFound({ status: "done", channel: pickHome(((result && result.channels) || []).filter(ordinary)) || null });
        })
        .catch(() => {
          if (!controller.signal.aborted) setFound({ status: "done", channel: null });
        });
      return () => controller.abort();
    }, [channels]);

    const create = async () => {
      setCreating(true);
      setError("");
      try {
        await session.channelCreation.create({ name: CHANNEL_NAME, description: CHANNEL_DESCRIPTION, visibility: "open" });
        if (typeof channels.refreshList === "function") channels.refreshList();
      } catch (reason) {
        setError(messageOf(reason));
      } finally {
        setCreating(false);
      }
    };

    if (found.status === "looking") return h("p", { role: "status", style: styles.muted }, "Looking for the #reviews channel...");
    if (found.channel)
      return h(
        "div",
        { style: styles.row },
        h("span", { style: styles.muted }, "Agents also file reviews in #reviews, which you haven't joined yet."),
        h(Button, { size: "sm", onClick: () => open({ channelId: found.channel.id }) }, "Open #reviews"),
      );
    const canCreate = session.channelCreation && typeof session.channelCreation.create === "function" && session.channelCreation.available !== false;
    return h(
      "div",
      { style: styles.row },
      h("span", { style: styles.muted }, "This community has no #reviews channel, where agents can file pages and pictures to review."),
      canCreate ? h(Button, { size: "sm", loading: creating, onClick: () => void create() }, "Create #reviews") : null,
      error ? h("span", { role: "alert", style: styles.danger }, error) : null,
    );
  }

  function Board({ asked, roomId, compact, open, navigation, home, filedNote }) {
    useShared();
    const [tab, setTab] = useState("open");
    const [everyone, setEveryone] = useState(!!roomId);
    const [room, setRoom] = useState(roomId || "");
    const [search, setSearch] = useState("");
    const [picked, setPicked] = useState(asked || null);
    const [ticked, setTicked] = useState(() => new Map()); // entry key -> the version that was on screen
    const [refusing, setRefusing] = useState(null); // the one reason for rejecting several, while it is typed
    const [reopenError, setReopenError] = useState("");

    useEffect(() => {
      if (everyone) void readRooms();
    }, [everyone, posted.live]);
    // A canvas has no live feed for plugins, so re-read it while the page is in view.
    useEffect(() => {
      void loadFiled();
      const tick = () => {
        if (document.visibilityState === "visible") void loadFiled();
      };
      const timer = setInterval(tick, POLL_MS);
      window.addEventListener("focus", tick);
      return () => {
        clearInterval(timer);
        window.removeEventListener("focus", tick);
      };
    }, []);
    const refresh = () => {
      void loadFiled();
      const live = posted.live;
      if (!live) return;
      live.rested.clear();
      follow(live);
      if (live.fresh) void live.fresh.refresh();
      if (live.replies) void live.replies.refresh();
      if (everyone) {
        live.rooms = { status: "idle" };
        void readRooms();
      }
    };
    useEffect(() => {
      if (!navigation || typeof navigation.onReload !== "function") return undefined;
      return navigation.onReload(() => {
        refresh();
        return true;
      });
    }, [navigation, everyone]);

    const all = entriesNow();
    // The review a message or link asked for opens wherever it is, even when it isn't the viewer's to answer.
    const askedFor = asked ? all.find((entry) => entry.key === asked) : null;
    const askedLane = askedFor ? laneOf(askedFor) : "";
    useEffect(() => {
      if (!asked || !askedLane) return;
      setPicked(asked);
      setTab(askedLane);
      setRoom("");
      if (!askedFor.mine) setEveryone(true);
    }, [asked, !!askedLane]);

    const scope = all.filter((entry) => everyone || entry.mine);
    const rooms = [...new Map(scope.map((entry) => [entry.roomId, entry.room]))].sort((a, b) => a[1].slice(0, 250).localeCompare(b[1].slice(0, 250)));
    const words = search.trim().toLowerCase();
    const inView = scope.filter((entry) => (!room || entry.roomId === room) && (!words || `${entry.title} ${entry.room} ${entry.item.note || entry.item.text || ""}`.toLowerCase().includes(words)));
    const count = (lane) => inView.filter((entry) => laneOf(entry) === lane).length;
    // Grouped by room, newest first in each; the room with the newest review leads.
    const lane = inView.filter((entry) => laneOf(entry) === tab).sort((a, b) => (b.at || 0) - (a.at || 0));
    const groups = [...new Set(lane.map((entry) => entry.roomId))].map((id) => lane.filter((entry) => entry.roomId === id));
    const shown = groups.flat();
    const current = shown.find((entry) => entry.key === picked) || shown[0] || null;
    const currentKey = current ? current.key : null;
    // Pin what is on screen, so a review that comes in can't swap it under the person's click.
    useEffect(() => {
      if (currentKey && currentKey !== picked) setPicked(currentKey);
    }, [currentKey, picked]);
    useEffect(() => setReopenError(""), [currentKey]);

    const free = shown.filter((entry) => entry.canAnswer && !busy(entry.key));
    // A tick covers the version it was put on: a review that changed since is not ticked any more.
    const chosen = free.filter((entry) => ticked.get(entry.key) === entry.shown);
    const tick = (entry, on) =>
      setTicked((now) => {
        const next = new Map(now);
        if (on) next.set(entry.key, entry.shown);
        else next.delete(entry.key);
        return next;
      });
    const clearTicks = () => {
      setTicked(new Map());
      setRefusing(null);
    };
    const together = (verdict, reason = "") => {
      startDecision(chosen, verdict, reason);
      clearTicks();
    };
    // One decided alone shows its Undo beside it, and here once another review is on screen.
    const batches = [...new Set([...pending].filter(([key, one]) => busy(key) && one.phase === "undo" && (one.batch.size > 1 || key !== currentKey)).map(([, one]) => one.batch))];
    useCountdown(batches.length ? batches[0].until : 0);

    const move = (event) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
      const by = event.key === "j" ? 1 : event.key === "k" ? -1 : 0;
      const next = by && shown[shown.indexOf(current) + by];
      if (!next) return;
      event.preventDefault();
      setPicked(next.key);
    };

    const tabButton = (id, label) => h(Button, { key: id, size: compact ? "sm" : "md", variant: tab === id ? "prominent" : "ghost", "aria-pressed": tab === id, onClick: () => setTab(id) }, `${label} (${count(id)})`);
    const heading = h(
      "div",
      { style: { ...styles.row, justifyContent: "space-between" } },
      compact ? null : h("h1", { style: { margin: 0 } }, "Team reviews"),
      h("div", { style: styles.row }, tabButton("open", "To decide"), tabButton("follow", "Waiting for the agent"), tabButton("done", "Done"), h(Button, { size: compact ? "sm" : "md", variant: "ghost", onClick: refresh }, "Refresh")),
    );
    const filters = h(
      "div",
      { style: styles.row },
      h(Button, { size: "sm", variant: everyone ? "ghost" : "prominent", "aria-pressed": !everyone, onClick: () => setEveryone(false) }, "For me"),
      h(Button, { size: "sm", variant: everyone ? "prominent" : "ghost", "aria-pressed": everyone, onClick: () => setEveryone(true) }, "Everyone in my rooms"),
      rooms.length > 1 || room
        ? h(
            "select",
            { "aria-label": "Room", value: room, onChange: (event) => setRoom(event.target.value), style: styles.field },
            h("option", { value: "" }, "All rooms"),
            ...(room && !rooms.some(([id]) => id === room) ? [h("option", { key: room, value: room }, "This room")] : []),
            ...rooms.map(([id, name]) => h("option", { key: id, value: id }, name)),
          )
        : null,
      h("input", { type: "search", "aria-label": "Search reviews", placeholder: "Search", value: search, onChange: (event) => setSearch(event.target.value), style: styles.field }),
    );

    const live = posted.live;
    const unreadable = filed.parsed && !filed.parsed.error ? filed.parsed.unreadable.length : 0;
    const homeName = home ? roomName(home) : "";
    const lost = all.filter(trouble);
    const notes = [
      lost.length
        ? h(
            "div",
            { key: "lost", role: "alert", style: styles.row },
            h("span", { style: styles.danger }, `${plural(lost.length, "answer")} of yours didn't get through or couldn't be confirmed.`),
            h(Button, { size: "sm", onClick: () => { setTab(laneOf(lost[0])); setRoom(""); setSearch(""); setEveryone(everyone || !lost[0].mine); setPicked(lost[0].key); } }, "Show"),
          )
        : null,
      filed.error && home ? h("p", { key: "load", role: "alert", style: styles.danger }, `Filed reviews didn't load: ${filed.error}`) : null,
      filed.parsed && filed.parsed.error ? h("p", { key: "canvas", role: "alert", style: styles.danger }, filed.parsed.error) : null,
      unreadable ? h("p", { key: "bad", role: "status", style: styles.danger }, `${plural(unreadable, "record")} in ${homeName}'s canvas can't be read and ${unreadable === 1 ? "is" : "are"} left as written.`) : null,
      home && filed.parsed && readOnlyChannel(home) ? h("p", { key: "ro", role: "status", style: styles.muted }, `You can read the reviews filed in ${homeName} but not decide them.`) : null,
      everyone && live && live.rooms.status === "loading" ? h("p", { key: "rooms", role: "status", style: styles.muted }, "Reading your rooms...") : null,
      everyone && live && live.rooms.status === "error" ? h("p", { key: "roomsbad", role: "alert", style: styles.danger }, `Older reviews in your rooms didn't load: ${live.rooms.error}`) : null,
      everyone && live && live.rooms.status === "ready" ? h("p", { key: "since", style: styles.faint }, `Other people's reviews since ${new Date(live.rooms.since * 1000).toLocaleDateString()}. One that a teammate posted for somebody else is listed once Buzz has loaded its message.`) : null,
      ...batches.map((batch, index) => {
        const keys = [...pending].filter(([, one]) => one.batch === batch && one.phase === "undo").map(([key]) => key);
        return h(
          "div",
          { key: `batch${index}`, role: "status", style: styles.row },
          h("span", { style: styles.muted }, `${DOING[pending.get(keys[0]).verdict]} ${plural(keys.length, "review")} in ${Math.max(1, Math.ceil((batch.until - Date.now()) / 1000))} s`),
          h(Button, { size: "sm", onClick: () => undo(keys) }, keys.length > 1 ? "Undo all" : "Undo"),
        );
      }),
    ];
    const where = home
      ? h(
          "p",
          { style: styles.faint },
          "Reviews posted in your rooms, and those filed in the canvas of ",
          h("button", { type: "button", style: styles.linkButton, onClick: () => open({ channelId: home.id }) }, homeName),
          ".",
        )
      : filedNote;

    const bar =
      tab === "open" && (free.length > 1 || chosen.length)
        ? h(
            "div",
            { style: styles.card },
            h(
              "div",
              { style: styles.row },
              h("span", { style: styles.muted }, chosen.length ? `${chosen.length} ticked` : "Tick several to decide them together"),
              chosen.length < free.length ? h(Button, { size: "sm", variant: "ghost", onClick: () => setTicked(new Map(free.map((entry) => [entry.key, entry.shown]))) }, "Select all") : null,
              chosen.length ? h(Button, { size: "sm", variant: "ghost", onClick: clearTicks }, "Clear") : null,
              chosen.length ? h(Button, { size: "sm", variant: "prominent", onClick: () => together("approved") }, `Approve ${chosen.length}`) : null,
              chosen.length ? h(Button, { size: "sm", onClick: () => (refusing === null ? setRefusing("") : together("rejected", refusing.trim())) }, `Reject ${chosen.length}`) : null,
            ),
            chosen.length && refusing !== null
              ? h("textarea", { "aria-label": "Reason for rejecting them", placeholder: "One reason for all of them. Optional; press Reject again to send", value: refusing, maxLength: 1600, onChange: (event) => setRefusing(event.target.value), style: styles.textarea })
              : null,
            chosen.length
              ? h("ul", { style: { ...styles.faint, paddingInlineStart: "1.25rem" }, "aria-label": "What approving does" }, ...chosen.map((entry) => {
                  const asked = entry.source === "posted" ? askedBy(entry.item) : null;
                  return h("li", { key: entry.key }, asked, asked ? ": " : null, entry.ask ? `${entry.title} If yes: ${entry.ask}` : entry.title);
                }))
              : null,
          )
        : null;

    const row = (entry) => {
      const wait = busy(entry.key) && waitOf(entry.key);
      const state = wait ? `${DOING[wait.verdict]}...` : trouble(entry) ? trouble(entry) : entry.item.unsent ? "Sending..." : entry.status !== "open" ? LABEL[entry.status] : relativeTime(entry.at);
      const kind = entry.source === "filed" ? [entry.item.kind === "media" ? "Media" : "Page", entry.item.by] : [entry.item.practice ? "Practice" : "", entry.mine ? "" : `for ${whoFor(entry.item)}`];
      return h(
        "li",
        { key: entry.key, style: { display: "flex", alignItems: "flex-start", gap: "var(--space-2, 8px)" } },
        tab === "open" && free.length > 1
          ? h("input", { type: "checkbox", "aria-label": `Tick ${entry.title}`, disabled: !free.includes(entry), checked: chosen.includes(entry), onChange: (event) => tick(entry, event.target.checked), style: { marginTop: "0.8rem" } })
          : null,
        h(
          "button",
          { type: "button", style: styles.listItem(entry.key === currentKey), "aria-current": entry.key === currentKey ? "true" : undefined, onClick: () => setPicked(entry.key) },
          h("span", { style: { overflowWrap: "anywhere" } }, entry.title),
          h("span", { style: { ...styles.faint, fontSize: "0.8125rem" } }, [...kind, state].filter(Boolean).join(" · ")),
        ),
      );
    };
    const listColumn = h(
      "div",
      { key: "list", style: styles.stack },
      bar,
      ...groups.map((group) =>
        h(
          "div",
          { key: group[0].roomId },
          h("h2", { style: { ...styles.muted, fontSize: "0.8125rem", fontWeight: 600 } }, group[0].room),
          h("ul", { style: styles.list, "aria-label": `Reviews in ${group[0].room}` }, ...group.map(row)),
        ),
      ),
    );

    // Beside the chat, the review that was opened comes before the list.
    const detail = current ? h(Detail, { key: current.key, entry: current, compact, open, reopenError, reopen: () => void reopen(current) }) : null;
    const loading = (home && !filed.parsed && !filed.error) || !live;
    const empty = loading ? "Loading reviews..." : tab === "open" ? (everyone ? "Nothing is waiting for a review." : "Nothing is waiting for you.") : tab === "follow" ? "No answered review is waiting for its agent." : "No finished reviews yet.";
    return h(
      "div",
      { style: { display: "contents" }, onKeyDown: move },
      heading,
      filters,
      ...notes,
      current
        ? h("div", { style: compact ? styles.stack : styles.split }, ...(compact && asked ? [detail, listColumn] : [listColumn, detail]))
        : h("p", { role: "status", style: styles.muted }, empty),
      where,
    );

    async function reopen(entry) {
      setReopenError("");
      try {
        await saveFiled(decide(entry.item.id, entry.item.status, "open"));
      } catch (reason) {
        setReopenError(messageOf(reason));
      }
    }
  }

  /** The address Buzz serves a posted picture from, or null for anything outside this community's own storage. */
  function mediaSrc(url, channelId) {
    const { session, origin } = posted.live;
    const at = new URL(url);
    if (at.origin !== origin || at.search || at.hash || !/^\/media\/[0-9a-f]{64}(\.[a-z0-9]{1,8})?$/.test(at.pathname)) return null;
    // Buzz answers its own storage with a signed address, and any other host with the address unchanged.
    const src = typeof session.media === "function" ? session.media(url, undefined, channelId) : null;
    return src && src !== url ? src : null;
  }
  /** A posted review's pictures. Whatever happens to one, the question and the buttons are elsewhere and stay. */
  function PostedPictures({ item, compact }) {
    const pictures = item.pictures.map(({ url, alt }) => ({
      url,
      alt: alt || `Picture sent with the review: ${item.question}`,
      src: mediaSrc(url, item.channelId),
      ours: new URL(url).origin === posted.live.origin,
    }));
    const pair = pairOf(pictures);
    return h(
      "section",
      { style: styles.stack, "aria-label": `The work: ${item.question}` },
      h("h3", { style: { margin: 0, fontSize: "1rem" } }, "The work"),
      pair ? h(Pictures, { item, pair, compact }) : null,
      ...(pair ? pair.rest : pictures).map((picture) => h(PostedPicture, { key: picture.url, ...picture, item })),
    );
  }
  /** One posted picture, or why it isn't there. `view` is the shared { zoom, onZoom } when it is half of a pair. */
  function PostedPicture({ url, src, ours, alt, item, view }) {
    const [broken, setBroken] = useState(false);
    const [large, setLarge] = useState(false);
    const [zoom, setZoom] = useState(null);
    const box = useRef(null);
    useEffect(() => {
      const dialog = box.current;
      if (large && dialog && !dialog.open) dialog.showModal ? dialog.showModal() : dialog.setAttribute("open", "");
    }, [large]);
    const inFrame = view ? { margin: "auto", padding: "var(--space-3, 12px)" } : null;
    if (!src)
      return ours
        ? h("p", { style: { ...styles.muted, ...inFrame } }, "This picture can't be shown here. ", h("button", { type: "button", style: styles.linkButton, onClick: () => openThread(item) }, "Open the message"))
        : h("p", { style: { ...styles.muted, overflowWrap: "anywhere", ...inFrame } }, "Picture on another site, not loaded: ", h("a", { href: url, target: "_blank", rel: "noreferrer noopener", style: { color: "var(--text-link)" } }, url));
    if (broken)
      return h(
        "div",
        { role: "status", style: { ...styles.row, ...inFrame } },
        h("span", { style: styles.muted }, `The picture didn't load (${alt}).`),
        h(Button, { size: "sm", onClick: () => setBroken(false) }, "Try again"),
        h(Button, { size: "sm", variant: "ghost", onClick: () => openThread(item) }, "Open the message"),
      );
    if (view) return h(Zoom, { src, alt, ...view, referrerPolicy: "no-referrer", onError: () => setBroken(true) });
    const close = () => {
      setLarge(false);
      setZoom(null);
    };
    return h(
      React.Fragment,
      null,
      h(
        "button",
        { type: "button", "aria-label": `Enlarge: ${alt}`, title: "Click to enlarge", style: styles.thumb, onClick: () => setLarge(true) },
        h("img", { src, alt, referrerPolicy: "no-referrer", onError: () => setBroken(true), style: { display: "block", maxWidth: "100%", maxHeight: styles.pictures.height, margin: "auto", objectFit: "contain" } }),
      ),
      large
        ? h(
            "dialog",
            { ref: box, "aria-label": alt, onClose: close, onKeyDown: (event) => event.stopPropagation(), style: styles.dialog },
            h("div", { style: { ...styles.row, justifyContent: "space-between" } }, h(ZoomControls, { zoom, onZoom: setZoom }), h(Button, { size: "sm", onClick: close }, "Close")),
            h("div", { style: styles.frame }, h(Zoom, { src, alt, zoom, onZoom: setZoom })),
          )
        : null,
    );
  }

  function Detail({ entry, compact, open, reopen, reopenError }) {
    const { item } = entry;
    const isFiled = entry.source === "filed";
    const about = isFiled
      ? [item.kind === "media" ? "Media" : "Page", item.by ? `from ${item.by}` : "", relativeTime(item.createdAt)]
      : [item.practice ? "Practice" : "", entry.room, `for ${whoFor(item)}`, askedBy(item) || `from ${nameOf(item.by)}`, relativeTime(item.at)];
    const thread = isFiled ? item.thread : { channel: item.channelId, id: item.id };
    return h(
      "article",
      { style: styles.stack },
      h("h2", { style: { margin: 0, overflowWrap: "anywhere" } }, entry.title),
      h("p", { style: styles.muted }, ...about.filter(Boolean).flatMap((one, index) => (index ? [" · ", one] : [one]))),
      !isFiled && item.pictures.length ? h(PostedPictures, { item, compact }) : null,
      isFiled && item.note ? h("p", { style: { margin: 0, whiteSpace: "pre-wrap" } }, item.note) : null,
      isFiled
        ? null
        : h(
            "dl",
            { style: { margin: 0, display: "flex", flexDirection: "column", gap: "var(--space-2, 8px)" } },
            ...item.rows.map(([label, text], index) =>
              h(
                "div",
                { key: index },
                h("dt", { style: { ...styles.muted, fontSize: "0.8125rem" } }, label),
                h("dd", { style: { margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }, ...withLinks(text)),
              ),
            ),
          ),
      item.page || thread
        ? h(
            "div",
            { style: styles.row },
            isFiled && item.page ? h("a", { href: item.page, target: "_blank", rel: "noreferrer noopener", style: { color: "var(--text-link)" } }, "Open the page") : null,
            thread
              ? h(
                  "button",
                  { type: "button", style: styles.linkButton, onClick: () => open({ channelId: thread.channel, messageId: thread.id, ...(thread.root ? { threadRootId: thread.root } : {}) }) },
                  isFiled ? "Open the agent's thread" : `Open it in ${entry.room}`,
                )
              : null,
          )
        : null,
      isFiled ? h(Pictures, { item }) : null,
      entry.status === "open" ? null : h("p", { role: "status", style: { ...styles.muted, whiteSpace: "pre-wrap" } }, ...withLinks(answerLine(entry))),
      entry.status === "open" && item.remark ? h("p", { style: styles.faint }, remarkLine(item)) : null,
      h(Decide, { entry, roomy: true }),
      entry.canReopen && !waitOf(entry.key)
        ? h("div", { style: styles.row }, h(Button, { variant: "ghost", onClick: reopen }, "Reopen"), item.thread ? h("span", { style: styles.faint }, "Reopening doesn't tell the agent; say so in its thread.") : null)
        : null,
      !isFiled && item.answer && item.answer.by === (posted.live && posted.live.viewer) && !item.closed
        ? h("p", { style: styles.faint }, `To take your answer back, delete your reply in the thread. If ${asker(entry)} has acted already, tell ${byPerson(entry) ? "them" : "it"} there.`)
        : null,
      reopenError ? h("p", { role: "alert", style: styles.danger }, reopenError) : null,
    );
  }

  /** Now and After under one zoom: a filed review's two addresses, or a posted review's `pair` (pairOf). */
  function Pictures({ item, pair, compact }) {
    const [view, setView] = useState("both");
    const [zoom, setZoom] = useState(null);
    const title = pair ? item.question : item.title;
    // A posted pair goes one above the other where two don't fit beside each other.
    const box = pair ? { ...styles.pictures, flexWrap: "wrap", height: "auto" } : styles.pictures;
    const figure = pair ? { ...styles.figure, flex: "1 1 14rem", height: compact || view === "both" ? "min(20rem, 45vh)" : styles.pictures.height, minHeight: styles.pictures.minHeight } : styles.figure;
    const half = (label, one) => h(PostedPicture, { key: one.url, ...one, alt: one.alt.includes(":") ? one.alt : `${label}: ${title}`, item, view: { zoom, onZoom: setZoom } });
    const picture = (label, src) =>
      h(
        "figure",
        { key: label, style: figure, "aria-label": `${label}: ${title}` },
        h("figcaption", { style: styles.caption }, label),
        h(
          "div",
          { style: styles.frame },
          pair
            ? half(label, src)
            : src
            ? h(Zoom, { src, alt: `${label}: ${title}`, zoom, onZoom: setZoom })
            : h("p", { style: { ...styles.muted, margin: "auto", padding: "var(--space-4, 16px)" } }, label === "Now" ? "Nothing before: this is new." : "No After picture was filed."),
        ),
      );
    return h(
      React.Fragment,
      null,
      h(
        "div",
        { style: { ...styles.row, justifyContent: "space-between" } },
        h(
          "div",
          { style: styles.row, role: "group", "aria-label": "Show" },
          ...[
            ["both", "Side by side"],
            ["now", "Now"],
            ["after", "After"],
          ].map(([id, label]) => h(Button, { key: id, variant: view === id ? "prominent" : "ghost", size: "sm", "aria-pressed": view === id, onClick: () => setView(id) }, label)),
        ),
        h(ZoomControls, { zoom, onZoom: setZoom }),
      ),
      h("div", { style: box }, view !== "after" ? picture("Now", (pair || item).now) : null, view !== "now" ? picture("After", (pair || item).after) : null),
    );
  }

  /** How many reviews wait for the viewer: posted ones, and filed ones once the page has read them. */
  function Badge() {
    useShared();
    let count = 0;
    if (posted.live) count = waitingCount();
    else {
      // Offline: the last count stays, for the same person and community.
      const { status, scope } = ctx.relay.snapshot();
      if (posted.held && status !== "ready" && scope === posted.held.scope) count = posted.held.count;
    }
    return count ? h("span", { "aria-label": `${count} to decide`, style: { fontVariantNumeric: "tabular-nums" } }, count > 99 ? "99+" : String(count)) : null;
  }
  /** In a room's header, only while a review waits there. */
  function RoomLauncher({ context, pressed, available, toggle }) {
    useShared();
    const count = posted.items.filter((item) => item.channelId === context.channelId && item.status === "open").length;
    if (!available() || (!count && !pressed)) return null;
    return h(Button, { size: "sm", variant: "ghost", title: "Reviews in this room", "aria-label": `Reviews in this room: ${count} open`, onClick: () => toggle(PANEL) }, `Reviews ${count}`);
  }

  ctx.pages.register({
    id: "reviews",
    title: "Team reviews",
    primary: true,
    badge: Badge,
    route: {
      version: 1,
      validate: (params) =>
        !!params && typeof params === "object" && !Array.isArray(params) && Object.entries(params).every(([key, value]) => key === "review" && typeof value === "string" && value.length <= 200),
    },
    component: ReviewsPage,
  });
  ctx.panels.register({
    id: "reviews",
    title: "Team reviews",
    matches: (target) => typeof target === "string" && target.startsWith(PANEL),
    inline: false,
    channelPlacement: "tab",
    channelLauncher: RoomLauncher,
    component: ReviewsPanel,
  });
  if (typeof ctx.conversation.registerAccessory === "function")
    ctx.conversation.registerAccessory({ id: "review", title: "Review", placement: "message", order: -10, component: MessageCard });

  ctx.effect(() => {
    syncPosted();
    const off = ctx.relay.subscribe(syncPosted);
    return () => {
      off();
      // A decision still in its undo wait isn't sent. Its note stays, so the next start shows it as not sent.
      for (const one of pending.values()) clearTimeout(one.batch.timer);
      pending.clear();
      closePosted();
    };
  });
}
