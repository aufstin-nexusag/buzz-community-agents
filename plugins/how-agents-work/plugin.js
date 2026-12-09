// How agents work: a Buzz plugin (API v1, plain JS, no build, no imports, no network).
// React comes from ctx.react.
//
// The page's text is not in this code. It lives in a marked section of the canvas of the community's
// #agents channel, so each community writes its own guide and example agents, and every member reads
// the same one. With no section there, the page says so and names the canvas an admin adds it to.
// It also adds a Setup tab to agents' pages (agents.registerTab), filled from the matching example.
export const inject = ["react", "pages", "navigation", "agents", "relay"];

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;
  const PLUGIN_ID = (ctx.pluginOwner && ctx.pluginOwner.id) || "nexus.agents";
  const PAGE_ID = "how-agents-work";
  const CHANNEL_NAME = "agents";
  const BEGIN = "<!-- how-agents-work v1 -->";
  const END = "<!-- /how-agents-work -->";
  const RELOAD_AFTER_MS = 30000;
  // Rows an example's card shows on the page; its Setup tab shows every row.
  const CARD_ROWS = 4;

  // ---------- The guide, from the #agents canvas ----------
  //
  // Format, between BEGIN and END:
  //   Text before the first "## " heading: the page's intro.
  //   "## Title" then "- point" lines: a guide section.
  //   "## Example: Name": an example agent. "- Label: value | sub" lines are its setup rows
  //     ("- Also matches: a, b" adds names it matches on agents' pages), plain lines are
  //     "What it does", and a ``` fenced block is "On each heartbeat".

  function parseGuide(content) {
    const all = typeof content === "string" ? content.replace(/\r\n?/g, "\n") : "";
    const first = all.indexOf(BEGIN);
    const last = all.indexOf(END);
    if (first === -1 || last < first) return null;
    const guide = { intro: [], sections: [], examples: [] };
    let current = null;
    let fence = null;
    for (const raw of all.slice(first + BEGIN.length, last).split("\n")) {
      const line = raw.trim();
      if (fence) {
        if (line.startsWith("```")) {
          if (current && current.kind === "example") current.onBeat = fence.join("\n").trim();
          fence = null;
        } else fence.push(raw.replace(/\s+$/, ""));
        continue;
      }
      if (line.startsWith("```")) {
        fence = [];
        continue;
      }
      if (!line || /^# /.test(line) || line.startsWith("<!--")) continue;
      const heading = /^##\s+(.+)$/.exec(line);
      if (heading) {
        const example = /^example:\s*(.+)$/i.exec(heading[1].trim());
        current = example
          ? { kind: "example", name: example[1].trim(), rows: [], aliases: [], text: [], onBeat: "" }
          : { kind: "section", title: heading[1].trim(), points: [] };
        (current.kind === "example" ? guide.examples : guide.sections).push(current);
        continue;
      }
      const bullet = /^[-*]\s+(.+)$/.exec(line);
      if (!current) {
        guide.intro.push(bullet ? bullet[1] : line);
      } else if (current.kind === "section") {
        current.points.push(bullet ? bullet[1] : line);
      } else if (bullet) {
        const row = /^([^:]{1,40}):\s+(.+)$/.exec(bullet[1]);
        if (row && /^also matches$/i.test(row[1].trim())) {
          current.aliases.push(...row[2].split(",").map((alias) => normal(alias)).filter(Boolean));
        } else if (row) {
          const [value, sub] = row[2].split(/\s+\|\s+/);
          current.rows.push([row[1].trim(), value.trim(), sub ? sub.trim() : undefined]);
        } else current.text.push(bullet[1]);
      } else current.text.push(line);
    }
    return guide;
  }

  // ---------- Reading the canvas ----------

  const listeners = new Set();
  let state = { key: "", status: "loading", guide: null, channel: null, error: "", at: 0 };
  let loading = null;
  const notifyAll = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A listener's own problem.
      }
    }
  };
  const setState = (next) => {
    state = next;
    notifyAll();
  };
  const messageOf = (reason) => (reason && typeof reason.message === "string" ? reason.message : String(reason));

  function relayNow() {
    try {
      return ctx.relay.snapshot() || {};
    } catch {
      return {};
    }
  }
  function where() {
    const snap = relayNow();
    const session = snap.session;
    const viewer = snap.viewer || (session && session.viewer) || "";
    const origin = snap.origin || (snap.scope && viewer ? snap.scope.slice(0, -(viewer.length + 1)) : "");
    return { snap, session, viewer, origin, key: `${origin}|${viewer}` };
  }

  const isHome = (channel) =>
    !!channel &&
    typeof channel.id === "string" &&
    typeof channel.name === "string" &&
    channel.name.replace(/^#/, "").trim().toLowerCase() === CHANNEL_NAME &&
    !channel.archived &&
    !channel.hidden &&
    (!channel.channelType || channel.channelType === "stream" || channel.channelType === "forum");
  const joined = (channel, viewer) => {
    if (!channel || !viewer) return false;
    const membership = channel.viewerMembership;
    return membership
      ? membership.pubkey === viewer && membership.joined
      : Array.isArray(channel.members) && channel.members.includes(viewer);
  };
  // The oldest wins, so everyone lands on the same channel if there are two.
  const oldest = (list) =>
    list.filter(isHome).sort((a, b) => (a.createdAt || Infinity) - (b.createdAt || Infinity) || a.id.localeCompare(b.id))[0];

  async function findChannel(session, viewer) {
    const channels = session.channels;
    if (channels && typeof channels.ensureList === "function") {
      try {
        await channels.ensureList();
      } catch {
        // The list below is what we have.
      }
    }
    let listed = [];
    try {
      listed = (channels && typeof channels.list === "function" && channels.list().channels) || [];
    } catch {
      listed = [];
    }
    const mine = oldest(listed.filter((channel) => joined(channel, viewer)));
    if (mine) return { channel: mine, joined: true };
    if (channels && typeof channels.searchPublic === "function") {
      try {
        const result = await channels.searchPublic(CHANNEL_NAME, { exact: true, limit: 5 });
        const found = oldest((result && result.channels) || []);
        if (found) return { channel: found, joined: false };
      } catch {
        // Treated as not found.
      }
    }
    return { channel: null, joined: false };
  }

  function load(force) {
    const { session, viewer, key } = where();
    if (!session) {
      if (state.status !== "connecting") setState({ ...state, key, status: "connecting" });
      return;
    }
    if (loading && loading.key === key) return;
    if (!force && state.key === key && state.status !== "connecting" && Date.now() - state.at < RELOAD_AFTER_MS) return;
    if (state.key !== key) setState({ key, status: "loading", guide: null, channel: null, error: "", at: 0 });
    const run = { key };
    loading = run;
    (async () => {
      if (!session.canvas || typeof session.canvas.read !== "function") return { status: "unsupported" };
      const found = await findChannel(session, viewer);
      if (!found.channel) return { status: "nochannel" };
      let head;
      try {
        head = await session.canvas.read(found.channel.id);
      } catch (reason) {
        return found.joined
          ? { status: "error", channel: found.channel, error: messageOf(reason) }
          : { status: "join", channel: found.channel };
      }
      const guide = parseGuide(head ? head.content : "");
      if (guide) return { status: "ready", channel: found.channel, guide };
      return { status: found.joined ? "empty" : "join", channel: found.channel };
    })()
      .catch((reason) => ({ status: "error", error: messageOf(reason) }))
      .then((result) => {
        if (loading === run) loading = null;
        if (where().key !== key) return;
        setState({ key, guide: null, channel: null, error: "", ...result, at: Date.now() });
      });
  }

  function subscribe(listener) {
    listeners.add(listener);
    let offRelay = null;
    try {
      offRelay = ctx.relay.subscribe(() => load(false));
    } catch {
      offRelay = null;
    }
    load(false);
    return () => {
      listeners.delete(listener);
      if (typeof offRelay === "function") {
        try {
          offRelay();
        } catch {
          // Already gone.
        }
      }
    };
  }
  function useGuide() {
    const [, setTick] = React.useState(0);
    React.useEffect(() => subscribe(() => setTick((n) => n + 1)), []);
    React.useEffect(() => {
      const tick = () => {
        if (document.visibilityState === "visible") load(false);
      };
      window.addEventListener("focus", tick);
      return () => window.removeEventListener("focus", tick);
    }, []);
    return state;
  }

  function openChannel(channel) {
    const { viewer, origin } = where();
    if (!channel || !viewer || !origin) return;
    Promise.resolve(
      ctx.navigation.open({ version: 1, kind: "conversation", scope: { viewer, communityOrigin: origin }, channelId: channel.id }),
    ).catch(() => {});
  }

  // ---------- Look ----------

  const TONES = {
    ok: { background: "var(--surface-categorical-green)", color: "var(--text-categorical-green)" },
    example: { background: "var(--surface-categorical-purple)", color: "var(--text-categorical-purple)" },
    plain: { background: "var(--surface-inset)", color: "var(--text-secondary)" },
  };
  const styles = {
    page: {
      padding: "var(--space-panel-inset, 20px)",
      display: "flex",
      flexDirection: "column",
      gap: "var(--space-5, 20px)",
      minWidth: 0,
    },
    grid: {
      display: "grid",
      gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 18rem), 1fr))",
      gap: "var(--space-3, 12px)",
      alignItems: "start",
    },
    card: {
      padding: "var(--space-4, 16px)",
      display: "flex",
      flexDirection: "column",
      gap: "var(--space-2, 8px)",
      minWidth: 0,
    },
    muted: { color: "var(--text-secondary)", margin: 0 },
    faint: { color: "var(--text-tertiary)", margin: 0, fontSize: "0.8125rem" },
    danger: { color: "var(--text-danger)", margin: 0 },
    list: {
      margin: 0,
      paddingInlineStart: "1.1rem",
      display: "flex",
      flexDirection: "column",
      gap: "var(--space-1, 4px)",
      color: "var(--text-secondary)",
    },
    pill: {
      display: "inline-block",
      fontSize: "0.8125rem",
      lineHeight: 1.5,
      padding: "0 var(--space-2, 8px)",
      borderRadius: "var(--radius-pill, 999px)",
      whiteSpace: "nowrap",
    },
    h2: { margin: 0, fontSize: "1.0625rem" },
    h3: { margin: 0, fontSize: "1rem" },
    pre: {
      margin: 0,
      whiteSpace: "pre-wrap",
      overflowWrap: "anywhere",
      padding: "var(--space-3, 12px) var(--space-4, 16px)",
      color: "var(--text-primary)",
      font: "inherit",
    },
  };

  const pill = (label, tone) => h("span", { style: { ...styles.pill, ...TONES[tone || "plain"] } }, label);
  const valueTone = (value) => (/^(hosted|linked|on)\b/i.test(value) ? "ok" : "plain");

  /** A card of label rows. Each row is [label, value, sub]; value and sub are optional. */
  function rowsBox(rows) {
    return h(
      "div",
      { className: "ui-card", style: { overflow: "hidden" } },
      ...rows.map(([label, value, sub], index) =>
        h(
          "div",
          {
            key: `${label}-${index}`,
            style: {
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "var(--space-2, 8px) var(--space-4, 16px)",
              padding: "var(--space-3, 12px) var(--space-4, 16px)",
              borderTop: index ? "1px solid var(--border-primary)" : "none",
            },
          },
          h(
            "div",
            { style: { flex: "1 1 12rem", minWidth: 0 } },
            h("div", { style: { fontWeight: 500, color: "var(--text-primary)" } }, label),
            sub ? h("div", { style: { ...styles.faint, marginTop: "var(--space-half, 2px)" } }, sub) : null,
          ),
          value === undefined || value === null || value === ""
            ? null
            : h("div", { style: { color: "var(--text-secondary)" } }, value),
        ),
      ),
    );
  }
  // Short values read as a pill; longer ones as plain text.
  const pillRows = (rows) =>
    rows.map(([label, value, sub]) => [label, value && value.length <= 24 ? pill(value, valueTone(value)) : value, sub]);

  const Button = (props) => {
    const ui = ctx.reflect.get("ui");
    return ui && ui.Button
      ? h(ui.Button, props)
      : h("button", { type: "button", onClick: props.onClick }, props.children);
  };

  function openGuide() {
    Promise.resolve(
      ctx.navigation.open({ version: 1, kind: "plugin", pluginId: PLUGIN_ID, pageId: PAGE_ID }),
    ).catch(() => {});
  }

  /** What to say when the guide isn't there; null when it is. */
  function guideNotice(current) {
    const home = `#${CHANNEL_NAME}`;
    const channelButton = current.channel
      ? h("div", null, h(Button, { variant: "prominent", onClick: () => openChannel(current.channel) }, `Open ${home}`))
      : null;
    switch (current.status) {
      case "ready":
        return null;
      case "connecting":
        return h("p", { role: "status", style: styles.muted }, "Buzz is still connecting to this community.");
      case "loading":
        return h("p", { role: "status", style: styles.muted }, "Loading the guide...");
      case "unsupported":
        return h("p", { role: "status", style: styles.muted }, "This version of Buzz doesn't give plugins channel canvases, so the guide can't load.");
      case "nochannel":
        return h(
          "p",
          { role: "status", style: styles.muted },
          `No content yet: this community has no ${home} channel. An admin creates an open channel named ${CHANNEL_NAME} and adds the guide to its canvas.`,
        );
      case "join":
        return h(
          React.Fragment,
          null,
          h("p", { role: "status", style: styles.muted }, `The guide lives in the canvas of ${home}, which you haven't joined yet. Join it to read the guide.`),
          channelButton,
        );
      case "error":
        return h(
          React.Fragment,
          null,
          h("p", { role: "alert", style: styles.danger }, `The guide didn't load: ${current.error || "unknown error"}.`),
          channelButton,
        );
      default:
        return h(
          React.Fragment,
          null,
          h("p", { role: "status", style: styles.muted }, `No content yet: an admin adds it in ${home}'s canvas.`),
          channelButton,
        );
    }
  }

  // ---------- The page ----------

  function exampleCard(example) {
    const rows = pillRows(example.rows.slice(0, CARD_ROWS));
    return h(
      "article",
      { key: example.name, className: "ui-card", style: styles.card, "aria-label": `${example.name}, example` },
      h(
        "div",
        { style: { display: "flex", alignItems: "flex-start", gap: "var(--space-2, 8px)" } },
        h("h3", { style: { ...styles.h3, flex: 1, minWidth: 0 } }, example.name),
        pill("Example", "example"),
      ),
      rows.length ? rowsBox(rows) : null,
      example.text.length
        ? h(
            "details",
            null,
            h("summary", { style: { cursor: "pointer", color: "var(--text-secondary)" } }, "What it does"),
            ...example.text.map((line, index) => h("p", { key: index, style: { ...styles.muted, marginTop: "var(--space-2, 8px)" } }, line)),
          )
        : null,
    );
  }

  function HowAgentsWork() {
    const current = useGuide();
    const guide = current.status === "ready" ? current.guide : null;
    const empty = guide && !guide.intro.length && !guide.sections.length && !guide.examples.length;
    return h(
      "section",
      { style: styles.page, "aria-label": "How agents work" },
      h(
        "header",
        { style: { display: "flex", flexDirection: "column", gap: "var(--space-1, 4px)" } },
        h("h1", { style: { margin: 0 } }, "How agents work"),
        ...(guide ? guide.intro : []).map((line, index) => h("p", { key: index, style: styles.muted }, line)),
      ),
      guideNotice(empty ? { ...current, status: "empty" } : current),
      guide && guide.sections.length
        ? h(
            "div",
            { style: styles.grid },
            ...guide.sections.map((section, index) =>
              h(
                "section",
                { key: `${section.title}-${index}`, className: "ui-card", style: styles.card, "aria-label": section.title },
                h("h2", { style: styles.h2 }, section.title),
                h("ul", { style: styles.list }, ...section.points.map((point, at) => h("li", { key: at }, point))),
              ),
            ),
          )
        : null,
      guide && guide.examples.length
        ? h(
            "section",
            { "aria-label": "Example agents", style: { display: "flex", flexDirection: "column", gap: "var(--space-3, 12px)" } },
            h(
              "div",
              { style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-2, 8px)" } },
              h("h2", { style: styles.h2 }, "Example agents"),
              pill("Examples, not live agents", "example"),
            ),
            h(
              "p",
              { style: styles.muted },
              "These show how agents here are meant to be set up. They are examples: the names, owners and schedules may change, and this page doesn't start or change any agent.",
            ),
            h("div", { style: styles.grid }, ...guide.examples.map(exampleCard)),
          )
        : null,
      current.channel && guide
        ? h("p", { style: styles.faint }, `This page's text is kept in the canvas of #${current.channel.name}.`)
        : null,
    );
  }

  ctx.pages.register({
    id: PAGE_ID,
    title: "How agents work",
    primary: true,
    component: HowAgentsWork,
  });

  // ---------- The Setup tab on agents' pages ----------

  function normal(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }
  function matchExample(guide, name) {
    const wanted = normal(name);
    if (!wanted || !guide) return undefined;
    return guide.examples.find((example) =>
      [normal(example.name), ...example.aliases].some((alias) => alias && (wanted === alias || wanted.startsWith(`${alias} `))),
    );
  }

  function harnessTitle(agent) {
    try {
      const types = typeof ctx.agents.types === "function" ? ctx.agents.types() : [];
      const found = types.find((type) => type && `${type.pluginId}/${type.id}` === agent.type);
      if (found && found.title) return found.title;
    } catch {
      // Fall back to the type key below.
    }
    return typeof agent.type === "string" && agent.type ? agent.type.split("/").pop() : "Unknown";
  }

  function liveFacts(agent) {
    const place = agent.place;
    const at =
      place === "here"
        ? ["Local", "Runs on this computer, only while Buzz is open here."]
        : place === "hosted"
          ? ["Hosted", "Runs with its provider, so it keeps working while this computer is off."]
          : place === "elsewhere"
            ? ["Another computer", "Runs on another of its owner's computers, only while Buzz is open there."]
            : ["Unknown", "Buzz didn't say where it runs."];
    const on =
      place === "here"
        ? "This computer"
        : place === "hosted"
          ? "Its provider"
          : place === "elsewhere"
            ? "Another of its owner's computers"
            : "Unknown";
    return { where: at, on, runs: harnessTitle(agent) };
  }

  function SetupTab(props) {
    const current = useGuide();
    const agent = props.agent || {};
    const example = matchExample(current.guide, agent.name);
    const live = liveFacts(agent);
    const section = (title, ...children) =>
      h(
        "section",
        { key: title, "aria-label": title, style: { display: "flex", flexDirection: "column", gap: "var(--space-2, 8px)" } },
        h("h3", { style: styles.h3 }, title),
        ...children,
      );
    const guideButton = h("div", { key: "guide" }, h(Button, { variant: "subtle", onClick: openGuide }, "How agents work"));
    const inBuzz = section(
      "In Buzz now",
      rowsBox([
        ["Where it runs", pill(live.where[0], live.where[0] === "Hosted" ? "ok" : "plain"), live.where[1]],
        ["Runs on", live.on],
        ["Harness", live.runs],
      ]),
    );

    const parts = example
      ? [
          h(
            "p",
            { key: "note", style: { ...styles.muted, display: "flex", flexWrap: "wrap", gap: "var(--space-2, 8px)", alignItems: "center" } },
            pill("Example", "example"),
            `Example setup for ${example.name}, from the guide in #${CHANNEL_NAME}'s canvas. It shows how this agent is meant to be set up; Buzz doesn't enforce it.`,
          ),
          example.rows.length ? section("How this agent is set up", rowsBox(pillRows(example.rows))) : null,
          example.text.length
            ? section("What it does", ...example.text.map((line, index) => h("p", { key: index, style: styles.muted }, line)))
            : null,
          example.onBeat ? section("On each heartbeat", h("div", { className: "ui-card" }, h("p", { style: styles.pre }, example.onBeat))) : null,
          guideButton,
          inBuzz,
        ]
      : [
          h(
            "p",
            { key: "note", style: styles.muted },
            current.status === "ready"
              ? `No setup is recorded for this agent in #${CHANNEL_NAME}'s canvas. The rows Buzz knows are filled in below.`
              : "No setup is recorded for this agent. The rows Buzz knows are filled in below.",
          ),
          section(
            "How this agent is set up",
            rowsBox([["Who can wake it", pill("Owner"), "Buzz's default: it does work only for its owner. Others can talk to it."]]),
          ),
          guideButton,
          inBuzz,
        ];

    return h(
      "div",
      { style: { display: "flex", flexDirection: "column", gap: "var(--space-4, 16px)", minWidth: 0 } },
      ...parts.filter(Boolean),
    );
  }

  // Older hosts without agents.registerTab keep the page.
  if (typeof ctx.agents.registerTab === "function") {
    ctx.agents.registerTab({ id: "setup", title: "Setup", component: SetupTab });
  }
}
