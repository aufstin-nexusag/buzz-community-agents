// Self-check for plugins/reviews: the canvas format and its decisions, and posted reviews and their answers.
// Run: node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { reviewsFormat, apply } from "../plugins/reviews/plugin.js";

const { BEGIN, END, parseReviews, decide } = reviewsFormat;
const item = {
  id: "home-hero-1",
  title: "Home page hero",
  kind: "page",
  now: "https://example.com/now.png",
  after: "https://example.com/after.png",
  by: "Copywriter (cloud)",
  createdAt: 1797286000,
};

test("an agent's plain JSON line is read, and a decision rewrites the section only", () => {
  const canvas = `Notes above.\n\n${BEGIN}\n<!-- review-item ${JSON.stringify(item)} -->\n${END}\n\nNotes below.`;
  const parsed = parseReviews(canvas);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].status, "open");
  const next = parsed.write(decide(item.id, "open", "approved", { by: "ab".repeat(32), at: 1797287000 })(parsed.items));
  assert.ok(next.startsWith("Notes above.\n\n") && next.endsWith("\n\nNotes below."));
  const again = parseReviews(next);
  assert.equal(again.items[0].status, "approved");
  assert.equal(again.items[0].decision.at, 1797287000);
  assert.equal(again.unreadable.length, 0);
  // Written records never carry "-" inside the HTML comment.
  assert.ok(!next.split("\n").find((l) => l.startsWith("<!-- review-item")).slice(17, -4).includes("-"));
  // A second decision from the stale "open" view is refused.
  assert.throws(() => decide(item.id, "open", "changes", { by: "x", at: 1 })(again.items), /already marked/);
  // Reopen clears the decision.
  const reopened = decide(item.id, "approved", "open")(again.items)[0];
  assert.equal(reopened.status, "open");
  assert.equal(reopened.decision, undefined);
});

test("bad records are kept as written, never dropped; no section means a new one", () => {
  const bad = [
    `<!-- review-item ${JSON.stringify({ ...item, now: "http://insecure.example/x.png" })} -->`,
    `<!-- review-item ${JSON.stringify({ ...item, id: "two", now: undefined, after: undefined })} -->`,
    `<!-- review-item {not json -->`,
    `<!-- review-item ${JSON.stringify(item)} -->`,
    `<!-- review-item ${JSON.stringify(item)} -->`,
  ];
  const parsed = parseReviews(`${BEGIN}\n${bad.join("\n")}\n${END}`);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.unreadable.length, 4);
  const written = parsed.write(parsed.items);
  for (const line of bad.slice(0, 3)) assert.ok(written.includes(line));
  const empty = parseReviews("Just a note.");
  assert.equal(empty.missing, true);
  assert.equal(parseReviews(empty.write([item])).items[0].id, item.id);
  assert.match(parseReviews(`${BEGIN}\nno end`).error, /no end marker/);
});

test("a decision keeps every other line in the section: notes, broken multi-line records, the agent's own layout", () => {
  const section = [
    BEGIN,
    "A person's note inside the section.",
    `<!-- review-item ${JSON.stringify({ ...item, id: "split" }).slice(0, 30)}`,
    `${JSON.stringify({ ...item, id: "split" }).slice(30)} -->`,
    `<!-- review-item ${JSON.stringify(item)} -->`,
    "Another note after it.",
    END,
  ].join("\n");
  const parsed = parseReviews(`top\n${section}\nbottom`);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.unreadable.length, 1);
  const next = parsed.write(decide(item.id, "open", "changes", { by: "x", at: 1, comment: "Bigger photo" })(parsed.items));
  const kept = section.split("\n").filter((line) => !line.startsWith(`<!-- review-item ${JSON.stringify(item)}`));
  for (const line of kept) assert.ok(next.includes(line), `kept: ${line}`);
  assert.equal(parseReviews(next).items[0].status, "changes");
  assert.ok(next.startsWith("top\n") && next.endsWith("\nbottom"));
  // Our summary line is refreshed in place once present, and nothing is duplicated.
  const twice = parseReviews(next).write(decide(item.id, "changes", "open")(parseReviews(next).items));
  const again = parseReviews(twice).write(decide(item.id, "open", "approved", { by: "x", at: 2 })(parseReviews(twice).items));
  assert.equal(again.split("<!-- review-item").length, next.split("<!-- review-item").length);
});

test("a decision rewrites only the decided review: others, look-alike notes, indents and CRLF stay", () => {
  const other = { ...item, id: "other", title: "A  spaced" };
  const decided = { ...item, id: "b", title: "B" };
  const section = [
    BEGIN,
    `<!-- review-item ${JSON.stringify(other)} -->`,
    "- **Approved** · my hand note",
    `  <!-- review-item ${JSON.stringify(decided)} -->`,
    END,
  ].join("\r\n");
  const parsed = parseReviews(section);
  const next = parsed.write(decide("b", "open", "approved", { by: "x", at: 1 })(parsed.items));
  const before = section.split("\n");
  const after = next.split("\n");
  assert.equal(after.length, before.length);
  assert.equal(after[1], before[1], "the other review's plain JSON line is untouched");
  assert.equal(after[2], before[2], "a person's note that looks like a summary stays");
  assert.ok(after[3].startsWith("  <!-- review-item ") && after[3].endsWith(" -->\r"), "indent and CRLF kept");
  assert.equal(parseReviews(next).items.find((i) => i.id === "b").status, "approved");
  // No change, no rewrite (the save path writes from the same parse it read).
  const again = parseReviews(next);
  assert.equal(again.write(again.items.map((i) => i)), next);
  // Our own summary line above the decided review is refreshed in place.
  const summed = next.replace("  <!-- review-item %7B%22id%22%3A%22b%22", "- **Approved** · B · Copywriter (cloud)\r\n  <!-- review-item %7B%22id%22%3A%22b%22");
  const p = parseReviews(summed);
  const reopened = p.write(decide("b", "approved", "open")(p.items));
  assert.ok(reopened.includes("- **Waiting** · B · Copywriter (cloud)\r\n"));
  assert.ok(reopened.includes("- **Approved** · my hand note\r\n"));
});

test("records with no id or a thread without a channel are refused", () => {
  const { cleanItem } = reviewsFormat;
  assert.equal(cleanItem({ ...item, id: undefined }), null);
  assert.equal(cleanItem({ ...item, thread: { id: "ab".repeat(32) } }), null);
  assert.ok(cleanItem({ ...item, thread: { channel: "c1", id: "ab".repeat(32) } }));
});

test("a rejection is stored as changes, so older copies still read it", () => {
  const parsed = parseReviews(`${BEGIN}\n<!-- review-item ${JSON.stringify(item)} -->\n${END}`);
  const next = parsed.write(decide(item.id, "open", "changes", { by: "x", at: 1, verdict: "rejected", comment: "Rejected." })(parsed.items));
  const read = parseReviews(next).items[0];
  assert.equal(read.status, "changes");
  assert.equal(read.decision.verdict, "rejected");
  assert.throws(() => decide(item.id, "open", "approved", {})([read]), /already marked this review rejected/);
});

const { POSTERS, parsePost, answerText, readAnswer, isPost, readPosted } = reviewsFormat;
const [bot] = POSTERS;
const [relay, me, ann] = ["11", "22", "33"].map((pair) => pair.repeat(32));
const id = (n) => n.toString(16).padStart(64, "0");
const ask = [
  "Practice review for Me or Ann (first answer counts): send example.com/a?b=1 to the calculator? Our read: yes, it is empty.",
  "- Found: one word on the page.",
  "- If yes: it redirects.",
  "- If no answer by Tue 5 Jan: nothing changes.",
  "Reply yes or no in this thread.",
].join("\n");
const post = { id: id(1), kind: 9, pubkey: bot, created_at: 100, content: ask, tags: [["h", "room"], ["p", me], ["p", ann]] };
const reply = (n, pubkey, content, more = {}) => ({ id: id(n), kind: 9, pubkey, created_at: 100 + n, content, tags: [["h", "room"], ["e", post.id, "", "reply"]], ...more });
const read = (events, root = post) => readPosted(root, (target) => events.filter((e) => e.tags.some((tag) => tag[0] === "e" && tag[1] === target)), relay);

test("a review post is read into its parts, and other text isn't one", () => {
  const parts = parsePost(ask);
  assert.equal(parts.practice, true);
  assert.equal(parts.who, "Me or Ann (first answer counts)");
  assert.equal(parts.question, "send example.com/a?b=1 to the calculator?");
  assert.deepEqual(parts.rows.map(([label]) => label), ["Our read", "Found", "If yes", "If no answer by Tue 5 Jan"]);
  assert.equal(parsePost("Review for the week: all good."), null);
  assert.equal(parsePost("Reviewed by Ann, 29 Dec: yes."), null);
});

test("a top-level post in the review shape is a review: ours, or anybody's that mentions somebody", () => {
  assert.ok(isPost(post, relay));
  assert.ok(isPost({ ...post, pubkey: ann }, relay));
  for (const pubkey of [bot, ann]) assert.ok(!isPost(reply(2, pubkey, ask), relay), "a thread reply");
  const alone = [["h", "room"]];
  assert.ok(isPost({ ...post, tags: alone }, relay));
  assert.ok(!isPost({ ...post, pubkey: ann, tags: alone }, relay), "a person's has to mention somebody");
  assert.ok(!isPost({ ...post, pubkey: ann, content: `> ${ask}` }, relay), "nor is a quote of a review one");
  for (const tag of [["e", "AB".repeat(32), "", "reply"], ["e", "bad", "", "root"], ["buzz:workflow", "true"]])
    assert.ok(!isPost({ ...post, pubkey: ann, tags: [...post.tags, tag] }, relay), `nor is one with ${tag}`);
  assert.ok(!isPost({ ...post, pubkey: relay }, relay), "the relay's own message is nobody's");
  assert.ok(!isPost({ ...post, pubkey: ann }, ""), "without the relay's key a person can't be told from the relay");
  const flow = [...post.tags, ["buzz:workflow", "true"], ["buzz:workflow-owner", bot], ["p", bot, "", "owner"]];
  assert.ok(isPost({ ...post, pubkey: relay, tags: flow }, relay));
  assert.ok(!isPost({ ...post, pubkey: ann, tags: flow }, relay), "a person can't claim the workflow's owner, nor pass as themselves");
  assert.deepEqual(read([], { ...post, pubkey: relay, tags: flow }).people, [me, ann], "the owner tag is no mention");
});

test("answers survive the round trip, and free text decides nothing", () => {
  for (const [verdict, comment] of [["approved"], ["approved", "Nice"], ["rejected"], ["rejected", "Too long"], ["changes", "Shorter"]]) {
    const back = readAnswer(answerText(verdict, comment));
    assert.deepEqual([back.verdict, back.comment], [verdict, comment]);
  }
  for (const text of ["yes but later", "no idea", "not yet", "", "Yes, change the title"]) assert.equal(readAnswer(text), null, text);
});

test("the first plain answer from somebody the review names counts, and nobody else's", () => {
  assert.equal(read([reply(2, id(9), "yes")]).status, "open");
  const open = read([reply(2, ann, "yes but later")]);
  assert.equal(open.status, "open");
  assert.equal(open.remark.by, ann);
  const done = read([reply(4, me, "No."), reply(3, ann, "Yes")]);
  assert.deepEqual([done.status, done.answer.by, done.closed], ["approved", ann, null]);
  const failed = read([reply(3, me, "Yes.", { delivery: "failed" })]);
  assert.equal(failed.status, "open", "an unsent answer is none");
  assert.deepEqual([failed.unsent.id, failed.unsent.state, failed.unsent.verdict], [id(3), "failed", "approved"]);
  for (const delivery of ["sending", "unknown"]) assert.equal(read([reply(3, me, "Yes.", { delivery })]).status, "open", "not known to have arrived");
  assert.equal(read([reply(3, me, "Yes.", { delivery: "accepted" })]).status, "approved");
  assert.equal(read([reply(3, me, "Yes.", { delivery: "failed" }), reply(4, me, "No.", { delivery: "failed" })]).unsent.verdict, "rejected", "the newest one");
  const closed = read([reply(3, ann, "Yes"), reply(4, bot, "Reviewed by Ann, 29 Dec: yes. Done.")]);
  assert.match(closed.closed.text, /Done\./);
  assert.equal(read([reply(4, bot, "No longer needed: fixed, 29 Dec.")]).status, "withdrawn");
});

test("edits and deletions count from the author only", () => {
  const change = (n, kind, pubkey, target, content = "") => ({ id: id(n), kind, pubkey, created_at: 200 + n, content, tags: [["h", "room"], ["e", target]] });
  assert.match(read([change(5, 40003, bot, post.id, ask.replace("calculator", "shop"))]).question, /shop/);
  assert.match(read([change(5, 40003, ann, post.id, ask.replace("calculator", "shop"))]).question, /calculator/);
  assert.equal(read([change(5, 5, bot, post.id)]), null);
  assert.ok(read([change(5, 5, ann, post.id)]));
  const yes = reply(3, ann, "Yes");
  assert.equal(read([yes, change(6, 5, ann, yes.id)]).status, "open");
});

test("a person's review is theirs alone to change or close, and ours is ours", () => {
  const theirs = { ...post, pubkey: ann, tags: [["h", "room"], ["p", me]] };
  const change = (n, kind, pubkey, content = "") => ({ id: id(n), kind, pubkey, created_at: 200 + n, content, tags: [["h", "room"], ["e", post.id]] });
  assert.equal(read([], theirs).by, ann);
  assert.equal(read([reply(3, ann, "Yes.")], theirs).status, "open", "asking is not being asked");
  assert.equal(read([reply(3, me, "Yes.")], theirs).status, "approved");
  for (const [root, own, other] of [[theirs, ann, bot], [post, bot, ann]]) {
    const edited = (by) => read([change(5, 40003, by, ask.replace("calculator", "shop"))], root).question;
    assert.match(edited(own), /shop/);
    assert.match(edited(other), /calculator/);
    assert.equal(read([change(5, 5, own)], root), null);
    assert.ok(read([change(5, 5, other)], root));
    assert.equal(read([reply(4, own, "No longer needed: fixed.")], root).status, "withdrawn");
    assert.equal(read([reply(4, other, "No longer needed: fixed.")], root).status, "open");
  }
  const byOwner = readPosted(theirs, (target) => (target === post.id ? [change(5, 40003, me, ask.replace("calculator", "shop"))] : []), relay, () => me);
  assert.match(byOwner.question, /shop/, "an agent's verified owner may edit it");
  const late = read([reply(3, me, "Yes."), change(5, 40003, ann, ask.replace("calculator", "shop"))], theirs);
  assert.deepEqual([late.status, late.editedAfter, /calculator/.test(late.question)], ["approved", true, true], "what was answered stays");
});

test("a badly formed picture is read at once", () => {
  for (const tail of ["![shot](data:image/png;base64," + "A".repeat(60000), "![" + "](b".repeat(20000)]) {
    const start = performance.now();
    assert.ok(parsePost(`Review for Me: ok? ${tail}`));
    assert.deepEqual(reviewsFormat.picturesOf(tail, []), []);
    assert.ok(performance.now() - start < 1000);
  }
});

test("a post's pictures are listed with their words, and stay out of its text", () => {
  const own = `https://x.example/media/${"ab".repeat(32)}.png`;
  const last = "Reply yes or no in this thread.";
  const at = (content, tags = []) => read([], { ...post, content, tags: [...post.tags, ...tags] });
  const inline = at(ask.replace(last, `![The Tools page](${own})\n${last}`));
  assert.deepEqual(inline.pictures, [{ url: own, alt: "The Tools page" }]);
  assert.ok(!JSON.stringify(inline.rows).includes("media"));
  for (const words of ["Chart [v2] of sales", "Chart [v2](final) of sales", "Chart of\nsales"]) {
    const read = at(ask.replace(last, `![${words}](${own})\n${last}`));
    assert.deepEqual([read.pictures, read.rows], [[{ url: own, alt: words.replace("\n", " ") }], inline.rows]);
  }
  assert.deepEqual(at(ask, [["imeta", `url ${own}`, "m image/png", "alt The Tools page"]]).pictures, [{ url: own, alt: "The Tools page" }]);
  assert.deepEqual(at(`${ask}\n${own}`).pictures, [{ url: own, alt: "" }]);
  assert.deepEqual(at(ask, [["imeta", `url ${own.replace("png", "mp4")}`, "m video/mp4"]]).pictures, []);
  assert.deepEqual(at(`${ask}\n![x](http://x.example/a.png) ![y](javascript:alert(1))`).pictures, []);
});

test("a picture named Now and one named After make a pair; anything else is no pair", () => {
  const { pairOf } = reviewsFormat;
  const [now, after, other] = ["now", "After: the new header", "Nowhere"].map((alt, index) => ({ url: `https://x.example/${index}.png`, alt }));
  assert.deepEqual(pairOf([other, after, now]), { now, after, rest: [other] });
  const second = { url: "https://x.example/3.png", alt: "Now" };
  assert.deepEqual(pairOf([now, after, second]), { now, after, rest: [second] });
  for (const pictures of [[], [now], [after, other], [now, other], [{ ...now, alt: "" }, after]]) assert.equal(pairOf(pictures), null);
});

test("apply registers one page, one side panel and one message card", () => {
  const got = [];
  const register = (kind) => (one) => got.push([kind, one.id, one.title]);
  apply({
    react: { createElement() {} },
    pages: { register: register("page") },
    panels: { register: register("panel") },
    conversation: { registerAccessory: register("card") },
    relay: {},
    navigation: {},
    reflect: { get: () => null },
    effect() {},
  });
  assert.deepEqual(got, [["page", "reviews", "Team reviews"], ["panel", "reviews", "Team reviews"], ["card", "review", "Review"]]);
});
