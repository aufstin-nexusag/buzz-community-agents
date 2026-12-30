// Independent check of plugins/community-agents, written from its requirements (R1 to R9).
// Run: node --test tests/community-agents.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { agentsFormat, apply, inject } from "../plugins/community-agents/plugin.js";
import { reviewsFormat } from "../plugins/reviews/plugin.js";

const { waitingOn, workIn, linesOf, firstLine, askOf } = agentsFormat;
const key = (n) => n.toString(16).padStart(64, "0");
const DESK = [...agentsFormat.DESKS][0];
const RELAY = key(0xfee), BOT = key(0xb1), BOT2 = key(0xb2), VIEWER = key(0xabc1), OTHER = key(0xabc2), STRANGER = key(0xabc3);
const ROOM = "room-1", FAR = "room-far";
const DAY = 86400;
const T = Math.floor(Date.now() / 1000) - 3600;
const isBot = (k) => k === BOT || k === BOT2 || k === DESK;

let n = 0;
const ev = (kind, pubkey, at, content, tags) => ({ id: key(0x9000 + ++n), kind, pubkey, created_at: at, content, tags });
const p = (...keys) => keys.map((k) => ["p", k]);
const post = (by, text, names = [VIEWER], at = T, room = ROOM) => ev(9, by, at, text, [["h", room], ...p(...names)]);
const reply = (by, to, text, at = T + 60, marker = "root") => ev(9, by, at, text, [["h", to.tags[0][1]], ["e", to.id, "", marker]]);
const edit = (by, to, text, at = T + 120) => ev(40003, by, at, text, [["h", ROOM], ["e", to.id]]);
const del = (by, to, kind = 5, extra = []) => ev(kind, by, T + 130, "", [["e", to.id], ...extra]);
const waits = (...events) => waitingOn(VIEWER, events, isBot, RELAY);
const listed = (...events) => waits(...events).length;
const work = (events, since = T - DAY, rooms = [ROOM]) => workIn(new Set(rooms), events, isBot, RELAY, since, VIEWER);
const REVIEW = "Review for hugo, joal: May we rename the Learn page? Our read: yes.\n- Found: it is empty.\nReply yes or no in this thread.";
const QUESTION = "@hugo Which photo should lead?";

// ---------- R1 ----------
test("R1 lists an agent's or desk's question or review that names the viewer", () => {
  assert.equal(listed(post(BOT, QUESTION)), 1);
  assert.equal(listed(post(DESK, REVIEW)), 1);
  assert.equal(waits(post(DESK, REVIEW))[0].kind, "review");
  assert.equal(waits(post(DESK, `Practice ${REVIEW}`))[0].kind, "practice");
  assert.equal(listed(post(BOT, "Two facts.\nWhich one do you want?\nThanks.")), 1);
});
test("R1 leaves out people, unnamed, no question, thread replies, two rooms, other kinds", () => {
  assert.equal(listed(post(OTHER, QUESTION)), 0);
  assert.equal(listed(post(BOT, QUESTION, [OTHER])), 0);
  assert.equal(listed(post(BOT, "Done.")), 0);
  const top = post(BOT, "Done.");
  for (const marker of ["root", "reply"]) assert.equal(listed(top, ev(9, BOT, T + 5, QUESTION, [["h", ROOM], ["e", top.id, "", marker], ...p(VIEWER)])), 0, marker);
  assert.equal(listed(ev(9, BOT, T, QUESTION, [["h", ROOM], ["h", FAR], ...p(VIEWER)])), 0);
  assert.equal(listed(ev(9, BOT, T, QUESTION, p(VIEWER))), 0);
  assert.equal(listed(ev(1, BOT, T, QUESTION, [["h", ROOM], ...p(VIEWER)])), 0);
});
test("R1 an uppercase key in a p tag still names the viewer", () => assert.equal(listed(post(BOT, QUESTION, [VIEWER.toUpperCase()])), 1));
test("R1 workflow posts: one owner counts, an owner label is no mention, two owners or a stranger's signature do not", () => {
  const flow = (tags, by = RELAY) => ev(9, by, T, QUESTION, [["h", ROOM], ...tags]);
  assert.equal(listed(flow([["buzz:workflow-owner", DESK], ...p(VIEWER)])), 1);
  assert.equal(listed(flow([["buzz:workflow-owner", BOT], ...p(VIEWER)])), 1);
  assert.equal(listed(flow([["buzz:workflow-owner", DESK], ["buzz:workflow-owner", BOT], ...p(VIEWER)])), 0);
  assert.equal(listed(flow([["buzz:workflow-owner", DESK], ...p(VIEWER)], STRANGER)), 0);
  assert.equal(listed(flow([["buzz:workflow-owner", OTHER], ...p(VIEWER)])), 0);
  assert.equal(listed(flow([["buzz:workflow-owner", DESK], ["p", VIEWER, "", "owner"]])), 0);
});
test("R1 edits: the author's latest counts, a stranger's does not", () => {
  const a = post(BOT, QUESTION);
  assert.equal(listed(a, edit(STRANGER, a, "Done.")), 1);
  assert.equal(listed(a, edit(BOT, a, "Done.")), 0);
  assert.equal(listed(a, edit(BOT, a, "Which one?", T + 300), edit(BOT, a, "Done.", T + 200)), 1);
  const b = post(BOT, "Done.");
  assert.equal(waits(b, edit(BOT, b, "Is that right?"))[0].text, "Is that right?");
});
test("R1 deletions: the author's counts (5 and 9005), a stranger's does not", () => {
  const a = post(BOT, QUESTION);
  assert.equal(listed(a, del(BOT, a)), 0);
  assert.equal(listed(a, del(BOT, a, 9005)), 0);
  assert.equal(listed(a, del(STRANGER, a)), 1);
  assert.equal(listed(a, del(STRANGER, a, 9005)), 1);
});
test("R2 a stranger's kind 5 with a k tag: the same answer as Team reviews", () => {
  const a = post(DESK, REVIEW), gone = del(STRANGER, a, 5, [["k", "9"]]);
  const team = reviewsFormat.readPosted(a, (id) => (id === a.id ? [gone] : []), RELAY);
  assert.equal(listed(a, gone) === 1, !!team && team.status === "open");
});
test("R1 the owner agent's edit and deletion of its own workflow post count", () => {
  const a = ev(9, RELAY, T, QUESTION, [["h", ROOM], ["buzz:workflow-owner", BOT], ...p(VIEWER)]);
  assert.equal(listed(a, del(BOT, a)), 0, "deletion");
  assert.equal(listed(a, edit(BOT, a, "Done.")), 0, "edit");
});
test("R1 a ? inside a URL is no question", () => {
  for (const text of ["See https://example.com/a?b=1 for it.", "See [the page](https://example.com/a?b=1).", "https://example.com/?"])
    assert.equal(askOf(text), null, text);
});
for (const text of ["May we ship it (or wait for Friday?)", 'Should we call it "Blue Dream?"', "_Which one should lead?_", "Is that right?!"])
  test(`R1 a question that ends inside a bracket, quote or emphasis is still a question: ${text}`, () => assert.ok(askOf(text)));
test("R1 a review whose head has no ? is not a review; a later question line is a question", () => {
  assert.equal(askOf("Review for hugo: the Learn page.\nReply yes or no."), null);
  assert.equal(askOf("Review for hugo: the Learn page.\nIs it fine?").kind, "question");
});

// ---------- R2 ----------
const ANSWERS = ["yes", "Yes.", "YEP!", "yeah", "y", "no", "Nope", "n", "Yes. Note: keep the title", "No. Reason: too early", "No, please change this first: the photo"];
const REMARKS = ["yes but later", "maybe", "yes please", "no idea, ask joal", "Yes, note: x", "", "Reviewed by me"];
test("R2 plain answers from any named person clear it; remarks and outsiders do not", () => {
  for (const said of ANSWERS) for (const who of [VIEWER, OTHER]) {
    const a = post(DESK, REVIEW, [VIEWER, OTHER]);
    assert.equal(listed(a, reply(who, a, said)), 0, said);
  }
  for (const said of REMARKS) {
    const a = post(DESK, REVIEW);
    assert.equal(listed(a, reply(VIEWER, a, said)), 1, said);
  }
  const a = post(DESK, REVIEW);
  assert.equal(listed(a, reply(STRANGER, a, "Yes.")), 1);
  assert.equal(listed(a, reply(VIEWER, a, "Yes.", T + 60, "reply")), 0, "a reply tagged reply");
});
test("R2 a closing reply from the asker clears it, from anyone else does not", () => {
  for (const said of ["Reviewed by joal, 30 Dec: yes. Done.", "**No longer needed**: the page is gone."]) {
    const a = post(DESK, REVIEW), b = post(BOT, REVIEW);
    assert.equal(listed(a, reply(DESK, a, said)), 0);
    assert.equal(listed(b, reply(BOT, b, said)), 0);
    assert.equal(listed(b, reply(BOT2, b, said)), 1);
    assert.equal(listed(a, reply(STRANGER, a, said)), 1);
  }
});
test("R2 the asker closing the review by editing the post itself clears it", () => {
  const a = post(DESK, REVIEW);
  assert.equal(listed(a, edit(DESK, a, "Reviewed by joal, 30 Dec: yes. The page is renamed.")), 0);
});
test("R2 a post edited to 'Reviewed by ...' is closed even when a ? is left in its text", () => {
  const a = post(DESK, "Review for hugo: May we rename it?\n- Found: is the page empty? Yes.");
  assert.equal(listed(a, edit(DESK, a, "Reviewed by joal, 30 Dec: yes. Renamed.\n- Found: is the page empty? Yes.")), 0);
});
test("R2 agrees with Team reviews' readPosted on open or not open", () => {
  const texts = {
    plain: REVIEW,
    bold: "**Review for hugo:** May we rename it? Our read: yes.",
    practice: "Practice review for hugo: May we rename it?",
    url: "Review for hugo: May we use https://x.example/a?b=1 now? Our read: yes.",
    noQuestion: "Review for hugo: the Learn page.",
    codeQuestion: "Review for hugo: Should we rename `Learn?`",
    linkQuestion: "Review for hugo: Should we keep [this page?](https://x.example/a)",
    picture: "Review for hugo: May we swap it?\n![Now: [old] header](https://x.example/a.png)",
    doubleSpace: "Review  for hugo: May we swap it?",
  };
  const replies = {
    none: () => [],
    ...Object.fromEntries([...ANSWERS, ...REMARKS].map((said) => [`viewer:${said}`, (a) => [reply(VIEWER, a, said)]])),
    "other named": (a) => [reply(OTHER, a, "Yes.")],
    stranger: (a) => [reply(STRANGER, a, "Yes.")],
    "desk closes": (a) => [reply(DESK, a, "Reviewed by joal: yes.")],
    "desk remarks": (a) => [reply(DESK, a, "Pictures added.")],
    "desk says yes": (a) => [reply(DESK, a, "Yes.")],
    "workflow closes": (a) => [ev(9, RELAY, T + 9, "No longer needed.", [["h", ROOM], ["e", a.id, "", "root"], ["buzz:workflow-owner", DESK]])],
    "answer deleted": (a) => { const r = reply(VIEWER, a, "Yes."); return [r, del(VIEWER, r)]; },
    "remark edited to yes": (a) => { const r = reply(VIEWER, a, "yes but later"); return [r, edit(VIEWER, r, "Yes.")]; },
    "post deleted": (a) => [del(DESK, a)],
    "deleted by stranger with k": (a) => [del(STRANGER, a, 5, [["k", "9"]])],
    "edited to closing": (a) => [edit(DESK, a, "Reviewed by joal: yes.")],
    "edited to closing with ?": (a) => [edit(DESK, a, "No longer needed: did the old page move? Yes.")],
    "asker named, says yes": (a) => { a.tags.push(["p", DESK]); return [reply(DESK, a, "Yes.")]; },
  };
  const off = [];
  for (const [t, text] of Object.entries(texts)) for (const [r, make] of Object.entries(replies)) {
    const a = post(DESK, text, [VIEWER, OTHER]);
    const events = [a, ...make(a)];
    const about = (id) => events.filter((e) => e.tags.some((tag) => tag[0] === "e" && tag[1] === id));
    const team = reviewsFormat.isPost(a, RELAY) ? reviewsFormat.readPosted(a, about, RELAY) : null;
    const theirs = !!team && team.status === "open";
    const ours = waits(...events).some((item) => item.kind !== "question");
    if (ours !== theirs) off.push(`${t} / ${r}: Agents ${ours ? "open" : "gone"}, Team reviews ${team ? team.status : "not a review"}`);
  }
  assert.deepEqual(off, []);
});

// ---------- R3 ----------
test("R3 a question clears on the viewer's reply, the asker's close or deletion, not on another person's reply", () => {
  const a = post(BOT, QUESTION);
  assert.equal(listed(a, reply(VIEWER, a, "ok whatever")), 0);
  assert.equal(listed(a, reply(OTHER, a, "Yes.")), 1);
  assert.equal(listed(a, reply(BOT, a, "Still thinking.")), 1);
  assert.equal(listed(a, reply(BOT, a, "No longer needed.")), 0);
  assert.equal(listed(a, del(BOT, a)), 0);
  const r = reply(VIEWER, a, "ok");
  assert.equal(listed(a, r, del(VIEWER, r)), 1);
});

// ---------- R5 ----------
test("R5 agents only, latest text, not deleted, one row per thread and agent, newest first, in the window", () => {
  const a = post(BOT, "First.", [], T), a2 = reply(BOT, a, "Second.", T + 50), a3 = reply(BOT2, a, "Mine.", T + 70);
  const person = post(OTHER, "Hi.", [], T + 80), gone = post(BOT, "Oops.", [], T + 90), old = post(BOT, "Old.", [], T - 2 * DAY);
  const far = post(BOT, "Elsewhere.", [], T, FAR);
  const rows = work([a, a2, a3, person, gone, del(BOT, gone), old, far, edit(BOT, a2, "Second, fixed."), edit(STRANGER, a3, "Hacked.")]);
  assert.deepEqual(rows.map((row) => row.text), ["Mine.", "Second, fixed."]);
  assert.equal(work([old], T - 7 * DAY).length, 1);
  assert.deepEqual(work([a3, a2, a]).map((row) => row.text), ["Mine.", "Second."], "order of events does not matter");
});
test("R5 when the agent's latest message is deleted, the one before it is shown", () => {
  const a = post(BOT, "First.", []), b = reply(BOT, a, "Second.");
  assert.deepEqual(work([a, b, del(BOT, b)]).map((row) => row.text), ["First."]);
});
test("R5 an agent's picture-only message still counts as its latest", () => {
  const a = post(BOT, "First.", []), b = reply(BOT, a, "![Now](https://x.example/a.png)");
  assert.equal(work([a, b])[0].id, b.id);
});

// ---------- R6 ----------
const plain = (text) => linesOf(text).join("\n");
test("R6 pictures, links, asterisks and backticks", () => {
  assert.equal(plain("**Done:** see [the *page*](https://x.example/a?b) and `code`"), "Done: see the page and code");
  assert.equal(plain("![Now](https://x.example/a.png)\nDone."), "Done.");
});
for (const [name, text, want] of [
  ["a link with a title", 'See [the page](https://x.example "Home") now', "See the page now"],
  ["a link whose address holds brackets", "See [the page](https://x.example/a_(b)) now", "See the page now"],
  ["a buzz: link", "See [the thread](buzz://message/1) now", "See the thread now"],
  ["a mailto: link", "Write [Jim](mailto:j@x.example) now", "Write Jim now"],
  ["a picture whose words hold brackets", "![Now: [old] header](https://x.example/a.png) Done.", "Done."],
  ["a picture inside a link", "[![Now](https://x.example/a.png)](https://x.example) Done.", "Done."],
]) test(`R6 plain words for ${name}`, () => assert.equal(plain(text), want));
test("R6 a long line is cut with an ellipsis and a single emoji is whole", () => {
  assert.equal(firstLine("abcdef", 4), "abc…");
  assert.equal(firstLine("ab\u{1F600}cd", 4), "ab\u{1F600}…");
  assert.equal(firstLine("abcd", 4), "abcd");
});
const graphemes = (text) => [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text)].map((one) => one.segment);
for (const [name, char] of [["family emoji", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"], ["flag", "\u{1F1FA}\u{1F1F8}"], ["skin tone", "\u{1F44D}\u{1F3FD}"], ["letter with a combining accent", "e\u0301"]])
  test(`R6 never splits a ${name} at the cut`, () => {
    const text = `aa${char}${"b".repeat(20)}`;
    for (let max = 2; max < 10; max++) {
      const kept = firstLine(text, max).replace(/…$/, "");
      const whole = graphemes(text);
      assert.ok(whole.some((_, i) => whole.slice(0, i).join("") === kept), `max ${max}: ${JSON.stringify(kept)}`);
    }
  });

// ---------- apply() with a stand-in host written here (R2, R4, R5, R7 to R9) ----------
const NOW = () => Math.floor(Date.now() / 1000);
/** `drops`: the relay stops handing out an event once it is deleted. */
function host({ events, channels, profiles, drops = false, session: more = {}, sidebar = true }) {
  const real = { now: Date.now, set: globalThis.setInterval, clear: globalThis.clearInterval, st: globalThis.setTimeout, ct: globalThis.clearTimeout };
  let skew = 0;
  const intervals = new Set(), timeouts = new Set(), subs = new Set(), calls = [], disposers = [];
  Date.now = () => real.now() + skew;
  globalThis.setInterval = (fn) => { const id = { fn }; intervals.add(id); return id; };
  globalThis.clearInterval = (id) => intervals.delete(id);
  globalThis.setTimeout = (fn, ms) => { const id = { fn, ms }; timeouts.add(id); return id; };
  globalThis.clearTimeout = (id) => timeouts.delete(id);
  const sub = () => { const id = {}; subs.add(id); return () => subs.delete(id); };
  const matches = (f, e) =>
    (!f.kinds || f.kinds.includes(e.kind)) && (!f.ids || f.ids.includes(e.id)) && (!f.authors || f.authors.includes(e.pubkey)) && (f.since === undefined || e.created_at >= f.since) &&
    (f.until === undefined || e.created_at <= f.until) && Object.entries(f).every(([k, v]) => k[0] !== "#" || e.tags.some((t) => t[0] === k.slice(1) && v.includes(t[1])));
  const session = {
    viewer: VIEWER, relayAuthor: RELAY,
    profiles: { snapshot: () => profiles, subscribe: sub },
    channels: { list: () => ({ channels }), ensureList: () => Promise.resolve(), subscribe: sub, subscribeList: sub },
    async readRemote(filters) {
      calls.push(filters);
      const gone = new Set(drops ? events.filter((e) => e.kind === 5).flatMap((e) => e.tags.filter((t) => t[0] === "e").map((t) => t[1])) : []);
      const found = new Map();
      for (const f of filters) for (const e of events.filter((e) => !gone.has(e.id) && matches(f, e)).sort((a, b) => b.created_at - a.created_at).slice(0, f.limit)) found.set(e.id, e);
      return [...found.values()];
    },
    ...more,
  };
  let page = null, card = null;
  const React = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }), useState: (v) => [v, () => {}], useEffect: () => {}, useRef: () => ({ current: null }) };
  apply({
    react: React,
    pages: { register: (one) => { page = one; } },
    navigation: { open: async () => ({ status: "opened" }) },
    relay: { snapshot: () => ({ session, origin: "wss://x.example", viewer: VIEWER, status: "ready" }), subscribe: sub },
    reflect: { get: (name) => (sidebar && name === "sidebarSections" ? { register: (one) => { card = one; return () => {}; } } : undefined) },
    effect: (start) => { disposers.push(start()); },
  });
  const text = (el) => {
    if (el === null || el === undefined || typeof el === "boolean") return "";
    if (typeof el !== "object") return String(el);
    if (Array.isArray(el)) return el.map(text).join("|");
    return typeof el.type === "function" ? text(el.type(el.props)) : `${text(el.props.children)}\n`;
  };
  const settle = async () => { for (let i = 0; i < 200; i++) await Promise.resolve(); await new Promise((ok) => setImmediate(ok)); for (let i = 0; i < 200; i++) await Promise.resolve(); };
  return {
    session, calls, intervals, timeouts, subs, disposers, settle,
    card: () => card,
    later: async (seconds) => { skew += seconds * 1000; for (const one of [...intervals]) one.fn(); await settle(); },
    page: () => text({ type: page.component, props: {} }),
    waiting: () => Number((/\((\d+)\)/.exec(card.rows.snapshot().map((row) => row.label).join(" ")) || [0, 0])[1]),
    end: () => { Date.now = real.now; globalThis.setInterval = real.set; globalThis.clearInterval = real.clear; globalThis.setTimeout = real.st; globalThis.clearTimeout = real.ct; },
  };
}
const room = (id, name, more = {}) => ({ id, name, channelType: "stream", archived: false, visibility: "public", members: [VIEWER, BOT], viewerMembership: { pubkey: VIEWER, joined: true }, ...more });
const people = () => new Map([[BOT, { name: "Copywriter", isAgent: true }], [BOT2, { name: "Shoal", isAgent: true }], [VIEWER, { name: "hugo", isAgent: false }], [DESK, { name: "Automations", isAgent: false }]]);
async function withHost(options, run) {
  const one = host({ channels: [room(ROOM, "market")], profiles: people(), ...options });
  const off = one.card() ? one.card().rows.subscribe(() => {}) : () => {};
  try { await one.settle(); await run(one, off); } finally { off(); one.end(); }
}
const recent = (by, text, names = [VIEWER], ago = 3000, id = ROOM) => post(by, text, names, NOW() - ago, id);

test("R4 nothing from a room the viewer has not joined, even when the relay hands it over", async () => {
  await withHost({ channels: [room(ROOM, "market"), room(FAR, "finance", { members: [BOT], viewerMembership: { pubkey: VIEWER, joined: false } })],
    events: [recent(BOT, "Secret question?", [VIEWER], 100, FAR), recent(BOT, "Secret news.", [VIEWER], 100, FAR), recent(BOT, "Open news.", [])] }, (one) => {
    assert.equal(one.waiting(), 0);
    assert.doesNotMatch(one.page(), /Secret/);
    assert.match(one.page(), /Open news/);
  });
});
test("R5 an item in Waiting on you is not repeated", async () => {
  await withHost({ events: [recent(BOT, "Which photo?")] }, (one) => {
    assert.equal(one.waiting(), 1);
    assert.equal(one.page().split("Which photo?").length - 1, 1);
  });
});
for (const drops of [false, true])
  test(`R1 R5 a message deleted after it was first read goes away (relay ${drops ? "stops handing it out" : "still hands it out"})`, async () => {
    const events = [recent(BOT, "Which photo?"), recent(BOT, "Wrong room, sorry.", [])];
    await withHost({ events, drops }, async (one) => {
      assert.equal(one.waiting(), 1);
      for (const e of [...events]) events.push(ev(5, BOT, NOW(), "", [["h", ROOM], ["e", e.id], ["k", "9"]]));
      await one.later(200);
      await one.later(200);
      assert.equal(one.waiting(), 0, "waiting");
      assert.doesNotMatch(one.page(), /Wrong room/);
    });
  });
test("R2 a named person's remark edited to 'Yes.' clears the review on the page", async () => {
  const a = recent(DESK, REVIEW), r = reply(VIEWER, a, "yes but later", NOW() - 2000);
  await withHost({ events: [a, r, edit(VIEWER, r, "Yes.", NOW() - 1900)] }, (one) => assert.equal(one.waiting(), 0));
});
test("R2 a deleted answer reopens the review on the page", async () => {
  const a = recent(DESK, REVIEW), r = reply(VIEWER, a, "Yes.", NOW() - 2000);
  await withHost({ events: [a, r, del(VIEWER, r)] }, (one) => assert.equal(one.waiting(), 1));
});
test("R2 an unanswered review 20 days old is still waiting (Team reviews reads 45 days)", async () => {
  await withHost({ events: [recent(DESK, REVIEW, [VIEWER], 20 * DAY)] }, (one) => assert.equal(one.waiting(), 1));
});
test("R2 a review posted in a direct message is waiting, as in Team reviews", async () => {
  await withHost({ channels: [room(ROOM, "Automations", { channelType: "dm", hidden: true })], events: [recent(DESK, REVIEW)] }, (one) => assert.equal(one.waiting(), 1));
});
test("R5 posts are read as soon as the room list arrives, not minutes later", async () => {
  const channels = [];
  let arrive;
  const wait = new Promise((ok) => { arrive = ok; });
  await withHost({ channels, events: [recent(BOT, "Open news.", [])], session: { channels: { list: () => ({ channels }), ensureList: () => wait } } }, async (one) => {
    channels.push(room(ROOM, "market"));
    arrive();
    await one.settle();
    assert.match(one.page(), /Open news/);
  });
});
test("R7 rooms offered: the team's own before #agents; never #general, a DM, an archived room or a huddle", async () => {
  const channels = [room("a", "agents"), room("g", "general"), room("d", "Copywriter", { channelType: "dm" }), room("x", "old", { archived: true }), room("u", "talk", { huddle: true }), room("m", "market"),
    room("p", "press", { members: [BOT2], viewerMembership: { pubkey: VIEWER, joined: false } }), room("q", "secret", { visibility: "private", members: [BOT2], viewerMembership: { pubkey: VIEWER, joined: false } })];
  await withHost({ channels, events: [] }, (one) => {
    const said = one.page();
    assert.match(said, /Ask in #market/);
    assert.match(said, /Join #press to ask/);
    assert.doesNotMatch(said, /(Ask in|Join) #(general|agents|Copywriter|old|talk|secret)/);
  });
});
test("R7 a huddle whose listed members are not loaded is not offered from the relay's copy", async () => {
  const meta = [ev(39000, RELAY, T, "", [["d", "u"], ["name", "talk"]]), ev(39002, RELAY, T, "", [["d", "u"], ...p(VIEWER, BOT)])];
  await withHost({ channels: [room("u", "talk", { huddle: true, members: undefined })], events: meta }, (one) => assert.doesNotMatch(one.page(), /#talk/));
});
test("R8 the page says nothing of who owns an agent", async () => {
  const profiles = people();
  profiles.set(BOT, { name: "Copywriter", isAgent: true, ownerPubkey: VIEWER });
  await withHost({ profiles, events: [] }, (one) => assert.doesNotMatch(one.page(), /Yours/));
});
test("R9 the interval and every subscription stop with the last listener", async () => {
  await withHost({ events: [] }, (one, off) => {
    assert.equal(one.intervals.size, 1);
    assert.ok(one.subs.size > 0);
    off();
    assert.equal(one.intervals.size, 0);
    assert.equal(one.subs.size, 0);
    assert.equal(one.timeouts.size, 0);
  });
});
test("R9 disabling the plugin during a read stops its timers", async () => {
  await withHost({ events: [], session: { readRemote: () => new Promise(() => {}) } }, (one, off) => {
    assert.ok(one.timeouts.size > 0);
    off();
    for (const stop of one.disposers) if (typeof stop === "function") stop();
    assert.equal(one.intervals.size, 0);
    assert.equal(one.timeouts.size, 0);
  });
});
test("R9 a bare host does not throw", async () => {
  assert.deepEqual([...inject].sort(), ["navigation", "pages", "react", "relay"]);
  for (const session of [{ readRemote: undefined, channels: undefined }, { profiles: undefined }, { presence: undefined, relayAuthor: undefined }])
    for (const sidebar of [true, false]) await withHost({ events: [], session, sidebar }, (one) => assert.ok(one.page().includes("Agents")));
});
test("R3 a question its asker edited to 'No longer needed ...' is closed even with a ? left in it", () => {
  const a = post(BOT, QUESTION);
  assert.equal(listed(a, edit(BOT, a, "No longer needed: which photo should lead?")), 0);
});
for (const drops of [false, true])
  test(`R2 an answer deleted after it was read puts the review back (relay ${drops ? "stops handing it out" : "still hands it out"})`, async () => {
    const a = recent(DESK, REVIEW), r = reply(VIEWER, a, "Yes.", NOW() - 2000), events = [a, r];
    await withHost({ events, drops }, async (one) => {
      assert.equal(one.waiting(), 0, "answered first");
      events.push(ev(5, VIEWER, NOW(), "", [["h", ROOM], ["e", r.id], ["k", "9"]]));
      await one.later(200);
      await one.later(200);
      assert.equal(one.waiting(), 1);
    });
  });
test("R5 in a busy week, an edit to a post past the first 500 shows after the next read", async () => {
  const events = Array.from({ length: 600 }, (_, i) => recent(BOT, `Post ${i}.`, [], 100 + i));
  await withHost({ events }, async (one) => {
    const last = events[599];
    events.push(ev(40003, BOT, NOW(), "Corrected text.", [["h", ROOM], ["e", last.id]]));
    const before = one.calls.length;
    await one.later(200);
    const asked = one.calls.slice(before).flat().filter((f) => f.kinds.includes(40003)).some((f) => f["#e"].includes(last.id));
    assert.ok(asked, "the edit was never asked for");
  });
});
test("R7 a public huddle only the relay lists is not offered to join (t tag 'huddle')", async () => {
  const meta = [ev(39000, RELAY, T, "", [["d", "u"], ["name", "talk"], ["t", "huddle"]]), ev(39002, RELAY, T, "", [["d", "u"], ...p(BOT)])];
  await withHost({ channels: [], events: meta }, (one) => assert.doesNotMatch(one.page(), /#talk/));
});

// ---------- Added for the second revision ----------
const thread = (by, rootId, text, ago, id = ROOM, names = []) => ev(9, by, NOW() - ago, text, [["h", id], ["e", rootId, "", "root"], ...p(...names)]);
test("R4 a reply never shows the first message of a thread that sits in a room the viewer has not joined", async () => {
  const secret = recent(OTHER, "Secret payroll note.", [], 500, FAR);
  const answer = thread(BOT, secret.id, "Looked into it.", 400);
  await withHost({ channels: [room(ROOM, "market"), room(FAR, "finance", { members: [BOT], viewerMembership: { pubkey: VIEWER, joined: false } })], events: [secret, answer] },
    (one) => assert.doesNotMatch(one.page(), /payroll/));
});
test("R5 a reply says who and what it answers, with the latest words, and nothing once those are deleted", async () => {
  const ask = recent(OTHER, "wich orders are held", [], 500), answer = thread(BOT, ask.id, "Three orders.", 400);
  const mine = recent(VIEWER, "What is new in **Oregon**?", [], 300), told = thread(BOT, mine.id, "Draft rules.", 200, ROOM, [VIEWER]);
  const events = [ask, answer, mine, told, ev(40003, OTHER, NOW() - 450, "Which orders are held", [["e", ask.id]])];
  const profiles = people();
  profiles.set(OTHER, { name: "Drew", isAgent: false });
  for (const drops of [false, true]) await withHost({ events: [...events], profiles, drops }, (one) => {
    assert.match(one.page(), /Answering Drew: Which orders are held/);
    assert.match(one.page(), /Answering you: What is new in Oregon\?/);
    assert.match(one.page(), /Answered you/);
  });
  for (const drops of [false, true]) await withHost({ events: [...events, ev(5, OTHER, NOW(), "", [["e", ask.id], ["k", "9"]])], profiles, drops }, (one) => {
    assert.doesNotMatch(one.page(), /orders are held/);
    assert.match(one.page(), /Three orders/);
  });
});
test("R5 a thread's first message deleted after it was read goes at the next read", async () => {
  const ask = recent(OTHER, "Private remark", [], 500), events = [ask, thread(BOT, ask.id, "Noted.", 400)];
  await withHost({ events }, async (one) => {
    assert.match(one.page(), /Private remark/);
    events.push(ev(5, OTHER, NOW(), "", [["e", ask.id]]));
    await one.later(200);
    assert.doesNotMatch(one.page(), /Private remark/);
  });
});
test("R5 a question still waiting is not written out again under What agents did", async () => {
  const a = recent(BOT, "Which photo should lead?");
  await withHost({ events: [a, thread(BOT, a.id, "Still waiting on this one.", 100)] }, (one) => {
    assert.equal(one.waiting(), 1);
    assert.equal(one.page().split("Which photo should lead?").length - 1, 1);
  });
});
test("R3 an old question the viewer answered does not come back when the agent posts in its thread again", async () => {
  const a = recent(BOT, "Which photo should lead?", [VIEWER], 50 * DAY);
  await withHost({ events: [a, thread(VIEWER, a.id, "The wide one.", 49 * DAY), thread(BOT, a.id, "Published.", 3600)] }, (one) => assert.equal(one.waiting(), 0));
});
test("R2 every answer is read when 150 reviews have over 500 replies between them", async () => {
  const events = [];
  for (let i = 0; i < 150; i++) {
    const at = 10 * DAY - i * 1000, a = recent(DESK, REVIEW, [VIEWER], at);
    events.push(a, thread(VIEWER, a.id, "Yes.", at - 10));
    for (let k = 0; k < 4; k++) events.push(thread(DESK, a.id, `Step ${k} done.`, at - 20 - k));
  }
  await withHost({ events }, (one) => assert.equal(one.waiting(), 0));
});
test("R5 a deletion is read when another message has over 500 edits", async () => {
  const gone = recent(BOT, "Wrong room, sorry.", [], 3000), busy = recent(BOT, "Progress.", [], 2900);
  const events = [gone, busy, ev(5, BOT, NOW() - 2950, "", [["e", gone.id]])];
  for (let i = 0; i < 520; i++) events.push(ev(40003, BOT, NOW() - 2800 + i, `Progress ${i}.`, [["e", busy.id]]));
  await withHost({ events }, (one) => assert.doesNotMatch(one.page(), /Wrong room/));
});
test("R2 an open review is still listed when over 1,000 newer agent messages name the viewer", async () => {
  const a = recent(DESK, REVIEW, [VIEWER], 30 * DAY);
  await withHost({ events: [a, ...Array.from({ length: 1005 }, (_, i) => recent(BOT, "Done.", [VIEWER], 20 * DAY - i))] }, (one) => assert.equal(one.waiting(), 1));
});
test("R5 the 24 hours are whole when agents posted over 1,500 times, or the page says something is missing", async () => {
  await withHost({ channels: [room(ROOM, "market"), room("quiet", "quiet")], events: [ev(9, BOT, NOW() - 80000, "Quiet room news.", [["h", "quiet"]]), ...Array.from({ length: 1600 }, (_, i) => recent(BOT, "Done.", [], 100 + i))] },
    (one) => assert.match(one.page(), /Quiet room news|missing/));
});
for (const [name, text] of [["an address in brackets", "Should I ship it (see https://x.example/a)?"], ["an address in angle brackets", "Shall I publish <https://x.example/a>?"]])
  test(`R1 a ? after ${name} ends the sentence`, () => assert.ok(askOf(text)));
test("R6 a bracketed word before a link stays as written", () => assert.equal(plain("[TBF] See [the page](https://x.example/a) now"), "[TBF] See the page now"));
test("R5 a file that is no picture is not called one", () => {
  const a = ev(9, BOT, T, "", [["h", ROOM], ["imeta", "url https://x.example/a.pdf", "m application/pdf"]]);
  assert.ok(!work([a]).some((row) => /picture/i.test(row.text)));
});
test("R6 a review's Our read and If yes are plain words, cut on whole characters", () => {
  const [item] = waits(post(DESK, "Review for hugo: May we use [the **new** page](https://x.example/a_(b)) now? Our read: yes, `it` is [live](buzz://m/1).\n- If yes: ![Now](https://x.example/a.png) **swap** it."));
  assert.equal(item.text, "May we use the new page now?");
  assert.equal(item.more, "Our read: yes, it is live. If yes: swap it.");
  const long = waits(post(DESK, `Review for hugo: May we? Our read: ${"\u{1F1FA}\u{1F1F8}".repeat(400)}`))[0].more;
  assert.match(long, /^Our read: (\u{1F1FA}\u{1F1F8})+…$/u);
});
test("R9 a failed round keeps the last good one, and the next good one replaces it", async () => {
  const events = [recent(BOT, "Which photo?")];
  await withHost({ events }, async (one) => {
    const good = one.session.readRemote;
    one.session.readRemote = () => Promise.reject(new Error("down"));
    await one.later(200);
    assert.equal(one.waiting(), 1);
    assert.match(one.page(), /couldn't read everything/);
    one.session.readRemote = good;
    events.length = 0;
    await one.later(200);
    assert.equal(one.waiting(), 0);
  });
});
test("R9 when the last listener goes during a read, no timer is left and nothing new starts", async () => {
  let free, count = 0;
  const held = new Promise((ok) => { free = ok; });
  await withHost({ events: [], session: { readRemote: () => { count += 1; return held; } } }, async (one, off) => {
    off();
    const left = one.timeouts.size, before = count;
    free([]);
    await one.settle();
    console.log(`listener gone mid-read: ${left} timers left, ${count - before} more reads started after it, ${one.timeouts.size} timers left once done`);
    assert.equal(left, 0);
    assert.equal(count, before);
  });
});
test("R9 disabling alone ends the plugin's own store subscriptions", async () => {
  await withHost({ events: [] }, (one) => {
    for (const stop of one.disposers) if (typeof stop === "function") stop();
    assert.equal(one.subs.size, 0);
  });
});

// ---------- Added for the third revision ----------
test("R1 a ? that ends a sentence right after an address counts; one that is all the address has does not", () => {
  assert.ok(askOf("Have you seen https://x.example/a?"));
  assert.equal(askOf("See the page (https://example.com/?)."), null);
});
test("R6 a picture whose words hold a line break is dropped whole", () => assert.equal(plain("![Now: the old\nheader](https://x.example/a.png)\nDone."), "Done."));
test("R3 a question naming the viewer by an uppercase key clears on the page once answered", async () => {
  const a = recent(BOT, "Which photo?", [VIEWER.toUpperCase()]);
  await withHost({ events: [a, reply(VIEWER, a, "The wide one.", NOW() - 2000)] }, (one) => assert.equal(one.waiting(), 0));
});
test("R4 a thread's first message in another joined room is not shown under this room", async () => {
  const first = recent(OTHER, "Finance words.", [], 500, FAR);
  await withHost({ channels: [room(ROOM, "market"), room(FAR, "finance")], events: [first, thread(BOT, first.id, "Looked into it.", 400)] }, (one) => {
    assert.match(one.page(), /Looked into it/);
    assert.doesNotMatch(one.page(), /Finance words/);
  });
});
test("R3 an answered question past the limit of messages read stays answered when its thread moves again", async () => {
  const a = recent(BOT, "Which photo should lead?", [VIEWER], 20 * DAY);
  const events = [a, thread(VIEWER, a.id, "The wide one.", 19 * DAY), thread(BOT, a.id, "Published.", 50), ...Array.from({ length: 2100 }, (_, i) => recent(BOT, "Done.", [VIEWER], 10 * DAY - i))];
  await withHost({ events }, (one) => {
    assert.equal(one.waiting(), 0);
    assert.match(one.page(), /named you in more than 2,000/);
  });
});
test("R5 the page says so when more was posted this week than it reads", async () => {
  await withHost({ events: Array.from({ length: 2100 }, (_, i) => recent(BOT, "Done.", [], 100 + i)) }, (one) => assert.match(one.page(), /posted more than 2,000/));
  await withHost({ events: [recent(BOT, "Done.", [])] }, (one) => assert.doesNotMatch(one.page(), /more than 2,000/));
});
/** A relay whose first reads wait until told, and stop when their signal says so. */
function slowSession(events) {
  const state = { slow: true, count: 0 };
  state.readRemote = (filters, options) => {
    state.count += 1;
    if (!state.slow) return Promise.resolve(filters.some((f) => f.kinds.includes(9) && f["#p"]) ? events : []);
    return new Promise((_, no) => options.signal.addEventListener("abort", () => no(new Error("aborted"))));
  };
  return state;
}
for (const together of [false, true])
  test(`R9 a read cut short by the last listener going is no failure when somebody looks again ${together ? "in the same moment" : "later"}`, async () => {
    const relay = slowSession([recent(BOT, "Which photo?")]);
    await withHost({ events: [], session: { readRemote: relay.readRemote } }, async (one, off) => {
      relay.slow = false;
      off();
      if (!together) await one.settle();
      const back = one.card().rows.subscribe(() => {});
      await one.settle();
      try {
        assert.doesNotMatch(one.page(), /couldn't read/);
        assert.equal(one.waiting(), 1);
      } finally { back(); }
    });
  });
/** One refresh's reads against a finite, indexed relay: `replies` to each ask and `edits` of each message. */
async function readsFor({ replies, edits }) {
  let serial = 0;
  const all = new Map(), about = new Map();
  const put = (kind, by, ago, tags) => {
    const e = { id: key(0x7000000 + ++serial), kind, pubkey: by, created_at: NOW() - ago, content: "Which one?", tags: [["h", ROOM], ...tags] };
    all.set(e.id, e);
    for (const t of tags) if (t[0] === "e") about.set(t[1], [...(about.get(t[1]) || []), e]);
    return e;
  };
  const community = Array.from({ length: 4000 }, (_, i) => i);
  const named = Array.from({ length: 2000 }, (_, i) => put(9, BOT, 8 * DAY + i * 60, p(VIEWER)));
  const posted = Array.from({ length: 2000 }, (_, i) => put(9, BOT, 100 + i * 60, [["e", put(9, OTHER, 9 * DAY, []).id, "", "root"]]));
  for (const a of named) for (let i = 0; i < replies; i++) put(9, OTHER, 7 * DAY + i, [["e", a.id, "", "root"]]);
  for (const a of [...all.values()]) for (let i = 0; i < edits; i++) put(40003, a.pubkey, 50 + i, [["e", a.id]]);
  const seen = { community: 0, messages: 0 };
  const newest = (list, f) => list.filter((e) => e.created_at <= (f.until ?? Infinity)).sort((a, b) => b.created_at - a.created_at).slice(0, f.limit);
  const readRemote = async (filters) => {
    const first = filters[0].kinds[0];
    seen[first === 0 || first === 39000 ? "community" : "messages"] += 1;
    return filters.flatMap((f) => {
      if (first === 0 || first === 39000) return newest(community.map((i) => ({ id: key(0x600000 + first * 100000 + i), kind: first, pubkey: OTHER, created_at: NOW() - i, content: "{}", tags: [["d", `c${i}`]] })), f);
      if (f.ids) return newest(f.ids.map((id) => all.get(id)), f);
      if (f["#e"]) return newest(f["#e"].flatMap((id) => about.get(id) || []).filter((e) => f.kinds.includes(e.kind)), f);
      return newest(f["#p"] ? named : posted, f);
    });
  };
  await withHost({ events: [], session: { readRemote } }, () => {});
  return `${seen.community + seen.messages} (${seen.community} community, ${seen.messages} messages)`;
}
test("R9 how many reads one refresh makes with every page full", async () => {
  for (const load of [{ replies: 0, edits: 0 }, { replies: 1, edits: 0 }, { replies: 3, edits: 1 }, { replies: 5, edits: 2 }])
    console.log(`reads in one refresh, ${load.replies} replies to each ask and ${load.edits} edits of each message: ${await readsFor(load)}`);
});

// ---------- Added for the fourth revision ----------
/** The stand-in relay, refusing reads of messages by id: all of them, or only the ones after the first. */
function refusing(events, after) {
  let seen = 0;
  const has = (f, e) => (!f.kinds || f.kinds.includes(e.kind)) && (!f.ids || f.ids.includes(e.id)) && (!f.authors || f.authors.includes(e.pubkey)) && !(e.created_at < f.since) && !(e.created_at > f.until) &&
    ["h", "e", "p"].every((k) => !f[`#${k}`] || e.tags.some((t) => t[0] === k && f[`#${k}`].includes(t[1])));
  return async (filters) => {
    if (filters[0].ids && ++seen > after) throw new Error("unsupported filter");
    return [...new Set(filters.flatMap((f) => events.filter((e) => has(f, e)).sort((a, b) => b.created_at - a.created_at).slice(0, f.limit)))];
  };
}
test("R5 a relay that refuses the read of first messages costs only the 'Answering' line", async () => {
  const ask = recent(OTHER, "Which orders are held", [], 500), open = recent(BOT, "Which photo?");
  const events = [ask, thread(BOT, ask.id, "Three orders.", 400), open];
  await withHost({ events: [], session: { readRemote: refusing(events, 0) } }, (one) => {
    assert.equal(one.waiting(), 1);
    assert.match(one.page(), /Three orders/);
    assert.doesNotMatch(one.page(), /couldn't read|Answering/);
  });
});
test("R4 R5 a deleted first message stays hidden when only part of the first messages could be read", async () => {
  const events = [];
  for (let i = 0; i < 700; i++) {
    const first = recent(OTHER, `Private remark ${i}`, [], 9000 - i);
    events.push(first, thread(BOT, first.id, "Noted.", 700 - i + 100), ev(5, OTHER, NOW() - 50, "", [["e", first.id]]));
  }
  await withHost({ events: [], session: { readRemote: refusing(events, 1) } }, (one) => assert.doesNotMatch(one.page(), /Private remark/));
});
test("R3 an answered question stays answered when only part of the first messages could be read", async () => {
  const a = recent(BOT, "Which photo should lead?", [VIEWER], 20 * DAY);
  const events = [a, thread(VIEWER, a.id, "The wide one.", 19 * DAY), thread(BOT, a.id, "Published.", 10)];
  for (let i = 0; i < 700; i++) events.push(thread(BOT, key(0x800000 + i), "Noted.", 100 + i));
  for (let i = 0; i < 2100; i++) events.push(recent(BOT, "Done.", [VIEWER], 10 * DAY - i));
  await withHost({ events: [], session: { readRemote: refusing(events, 1) } }, (one) => assert.equal(one.waiting(), 0));
});
