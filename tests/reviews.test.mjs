// Self-check for plugins/reviews: the canvas format and its decisions.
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

test("apply registers one Reviews page", () => {
  const pages = [];
  apply({ react: { createElement() {} }, pages: { register: (page) => pages.push(page) }, relay: {}, navigation: {}, reflect: { get: () => null } });
  assert.deepEqual(pages.map((page) => [page.id, page.title]), [["reviews", "Reviews"]]);
});
