// Agents in this community: a Buzz plugin (API v1, plain JS, no build, no imports, no network).
//
// Buzz's own Agents tab lists only the agents you own. This plugin lists every agent in the community you
// have open, whoever runs it, in a sidebar card and a page, with a button to ask each one in a channel you
// share with it. It reads Buzz's own community session (the relay's profiles and channel lists) and needs no
// other sign-in or server. Whether an agent answers you is still that agent's own choice.
export const inject = ["react", "pages", "navigation", "relay"];

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;
  const PLUGIN_ID = (ctx.pluginOwner && ctx.pluginOwner.id) || "communityagents.roster";
  const PAGE_ID = "community-agents";
  const AGENT_KEY = /^[0-9a-f]{64}$/;
  // An agent whose owner is a shared host account (a Buzz identity named "... Automations") runs around the
  // clock on that host rather than on a person's computer.
  const HOST_OWNER = /automations/i;

  // ---------- Reading the community ----------

  function relayNow() {
    try {
      return ctx.relay.snapshot() || {};
    } catch {
      return {};
    }
  }

  /** Channels where the viewer can ask the agent, a channel named "agents" first: ones the viewer has joined and
   * can write in, then public ones they can join (Buzz lists those as read-only until they join; join: true). */
  function askChannels(channels, pubkey, viewer) {
    const usable = [];
    for (const c of channels) {
      if (!c || !c.id || !Array.isArray(c.members) || !c.members.includes(pubkey)) continue;
      if (typeof c.name !== "string" || !c.name.trim() || c.archived || c.cached || c.type === "system") continue;
      const joined = !viewer || c.members.includes(viewer) || Boolean(c.viewerMembership && c.viewerMembership.joined === true);
      if (joined && !c.readOnly && c.viewerRole !== "guest") usable.push({ id: c.id, name: c.name.trim(), join: false });
      else if (!joined && c.visibility === "public" && c.joinRole !== "guest") usable.push({ id: c.id, name: c.name.trim(), join: true });
    }
    return usable.sort(
      (a, b) =>
        Number(a.join) - Number(b.join) ||
        Number(/^agents$/i.test(b.name)) - Number(/^agents$/i.test(a.name)) ||
        a.name.localeCompare(b.name),
    );
  }

  function readRoster() {
    const snap = relayNow();
    const session = snap.session;
    const base = { origin: snap.origin || null, viewer: snap.viewer || null, agents: [] };
    let profiles = null;
    try {
      profiles = session && session.profiles && session.profiles.snapshot ? session.profiles.snapshot() : null;
    } catch {
      profiles = null;
    }
    if (!base.origin || !profiles || typeof profiles.forEach !== "function") return { ...base, status: "waiting" };
    let channels = [];
    try {
      channels = (session.channels && session.channels.list && session.channels.list().channels) || [];
    } catch {
      channels = [];
    }
    const agents = [];
    profiles.forEach((profile, pubkey) => {
      if (!profile || !profile.isAgent || !AGENT_KEY.test(pubkey)) return;
      let ownerKey = null;
      try {
        ownerKey = session.profiles.owner ? session.profiles.owner(pubkey) : null;
      } catch {
        ownerKey = null;
      }
      ownerKey = ownerKey || profile.ownerPubkey || null;
      const ownerProfile = ownerKey && profiles.get ? profiles.get(ownerKey) : null;
      const ownerName =
        (ownerProfile && !ownerProfile.nameIsFallback && ownerProfile.name) || (ownerKey ? `${ownerKey.slice(0, 8)}...` : "");
      let presence;
      try {
        presence = session.presence && session.presence.status ? session.presence.status(pubkey) : undefined;
      } catch {
        presence = undefined;
      }
      agents.push({
        pubkey,
        name: (!profile.nameIsFallback && profile.name) || `${pubkey.slice(0, 8)}...`,
        picture: typeof profile.picture === "string" ? profile.picture : "",
        about: typeof profile.about === "string" ? profile.about.trim() : "",
        ownerName: ownerKey && ownerKey === base.viewer ? "You" : ownerName,
        hosted: HOST_OWNER.test(ownerName),
        presence: ["online", "away", "offline"].includes(presence) ? presence : undefined,
        askIn: askChannels(channels, pubkey, base.viewer),
      });
    });
    agents.sort((a, b) => Number(b.hosted) - Number(a.hosted) || a.name.localeCompare(b.name));
    return { ...base, status: "ready", agents };
  }

  /** Calls listener when the community, its profiles or its channels change. Returns the unsubscribe. */
  function subscribeRoster(listener) {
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
    const attach = () => {
      detach();
      const session = relayNow().session;
      // Load the channel list even when Channels isn't open, so Ask can find a shared channel.
      try {
        const loading = session && session.channels && session.channels.ensureList ? session.channels.ensureList() : null;
        if (loading && typeof loading.catch === "function") loading.catch(() => {});
      } catch {
        // An older host without ensureList.
      }
      const stores = [
        [session && session.profiles, "subscribe"],
        [session && session.channels, "subscribe"],
        [session && session.channels, "subscribeList"],
      ];
      for (const [store, method] of stores) {
        if (!store || typeof store[method] !== "function") continue;
        try {
          const off = store[method](listener);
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
    return () => {
      detach();
      if (typeof offRelay === "function") {
        try {
          offRelay();
        } catch {
          // Already gone.
        }
      }
    };
  }

  function useRoster() {
    const [, setTick] = React.useState(0);
    React.useEffect(() => subscribeRoster(() => setTick((n) => n + 1)), []);
    return readRoster();
  }

  async function openChannel(roster, channelId) {
    const result = await ctx.navigation.open({
      version: 1,
      kind: "conversation",
      scope: { viewer: roster.viewer, communityOrigin: roster.origin },
      channelId,
    });
    if (result && typeof result === "object" && result.status && result.status !== "opened") {
      throw new Error("Buzz couldn't open that channel.");
    }
  }

  // ---------- Look ----------

  const TONES = {
    ok: { background: "var(--surface-categorical-green)", color: "var(--text-categorical-green)" },
    warn: { background: "var(--surface-categorical-amber)", color: "var(--text-categorical-amber)" },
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
    card: { padding: "var(--space-4, 16px)", display: "flex", flexDirection: "column", gap: "var(--space-2, 8px)", minWidth: 0 },
    muted: { color: "var(--text-secondary)", margin: 0 },
    faint: { color: "var(--text-tertiary)", margin: 0, fontSize: "0.8125rem" },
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
  };
  const pill = (label, tone) => h("span", { style: { ...styles.pill, ...TONES[tone || "plain"] } }, label);
  const presenceTone = { online: "ok", away: "warn", offline: "plain" };
  const presenceLabel = { online: "Online", away: "Away", offline: "Offline" };

  const Button = (props) => {
    const ui = ctx.reflect.get("ui");
    return ui && ui.Button
      ? h(ui.Button, props)
      : h("button", { type: "button", onClick: props.onClick, disabled: props.disabled }, props.children);
  };

  /** Label rows in one card. Each row is [label, value, sub]; value and sub are optional. */
  function rowsBox(rows) {
    return h(
      "div",
      { className: "ui-card", style: { overflow: "hidden" } },
      ...rows.map(([label, value, sub], index) =>
        h(
          "div",
          {
            key: label,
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
          value === undefined || value === null || value === "" ? null : h("div", { style: { color: "var(--text-secondary)" } }, value),
        ),
      ),
    );
  }

  // ---------- The page ----------

  function AgentCard({ agent, roster, focused, onNote }) {
    const [busy, setBusy] = React.useState(false);
    const ask = async (channel) => {
      setBusy(true);
      try {
        await openChannel(roster, channel.id);
        onNote(
          channel.join
            ? `Opened #${channel.name}. Join it, then type @${agent.name} and your ask.`
            : `Opened #${channel.name}. Type @${agent.name} and your ask.`,
        );
      } catch (error) {
        onNote(String((error && error.message) || error));
      } finally {
        setBusy(false);
      }
    };
    return h(
      "article",
      {
        className: "ui-card",
        style: {
          ...styles.card,
          ...(focused ? { outline: "2px solid var(--text-categorical-green)", outlineOffset: "-2px" } : {}),
        },
        "aria-label": agent.name,
      },
      h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: "var(--space-2, 8px)" } },
        agent.picture
          ? h("img", { src: agent.picture, alt: "", width: 32, height: 32, style: { borderRadius: "var(--radius-pill, 999px)", flex: "none" } })
          : null,
        h("h3", { style: { ...styles.h3, flex: 1, minWidth: 0, overflowWrap: "anywhere" } }, agent.name),
        agent.presence ? pill(presenceLabel[agent.presence], presenceTone[agent.presence]) : null,
      ),
      rowsBox([
        agent.hosted
          ? ["Where it runs", pill("Hosted · 24/7", "ok"), "On the shared host, so it answers while laptops are closed."]
          : ["Where it runs", pill("Its owner's computer"), "Answers only while its owner's Buzz is open, and by default only its owner."],
        ["Run by", agent.ownerName || "Not known"],
      ]),
      agent.about ? h("p", { style: styles.muted }, agent.about) : null,
      agent.askIn.length
        ? h(
            "div",
            { style: { display: "flex", flexWrap: "wrap", gap: "var(--space-2, 8px)" } },
            ...agent.askIn.slice(0, 3).map((channel, index) =>
              h(
                Button,
                { key: channel.id, variant: index === 0 ? "prominent" : "subtle", disabled: busy, onClick: () => ask(channel) },
                channel.join ? `Join #${channel.name} to ask` : `Ask in #${channel.name}`,
              ),
            ),
          )
        : h("p", { style: styles.faint }, "It isn't in a channel you're in. Ask whoever runs it to add it to one you share."),
    );
  }

  function CommunityAgents(props) {
    const roster = useRoster();
    const focus = props && props.route && props.route.params ? props.route.params.agent : undefined;
    const [note, setNote] = React.useState("");
    const group = (title, sub, list) =>
      list.length
        ? h(
            "section",
            { "aria-label": title, style: { display: "flex", flexDirection: "column", gap: "var(--space-3, 12px)" } },
            h("h2", { style: styles.h2 }, `${title} (${list.length})`),
            h("p", { style: styles.muted }, sub),
            h(
              "div",
              { style: styles.grid },
              ...list.map((agent) => h(AgentCard, { key: agent.pubkey, agent, roster, focused: agent.pubkey === focus, onNote: setNote })),
            ),
          )
        : null;
    return h(
      "section",
      { style: styles.page, "aria-label": "Agents in this community" },
      h(
        "header",
        { style: { display: "flex", flexDirection: "column", gap: "var(--space-1, 4px)" } },
        h("h1", { style: { margin: 0 } }, "Agents in this community"),
        h(
          "p",
          { style: styles.muted },
          "Every agent in this community, whoever runs it. To ask one, open a channel it's in and tag it with @. Each agent decides whom it does work for.",
        ),
      ),
      note ? h("p", { role: "status", style: styles.muted }, note) : null,
      roster.status !== "ready"
        ? h("p", { style: styles.muted }, "Buzz is still connecting to this community.")
        : roster.agents.length === 0
          ? h("p", { style: styles.muted }, "No agents in this community yet.")
          : null,
      group("Hosted agents", "They run around the clock on the community's shared host.", roster.agents.filter((a) => a.hosted)),
      group("People's own agents", "They run on their owners' computers.", roster.agents.filter((a) => !a.hosted)),
    );
  }

  ctx.pages.register({
    id: PAGE_ID,
    title: "Agents in this community",
    primary: true,
    route: {
      version: 1,
      validate: (params) =>
        !!params && typeof params === "object" && !Array.isArray(params) &&
        Object.entries(params).every(([key, value]) => key === "agent" && typeof value === "string" && value.length <= 128),
    },
    component: CommunityAgents,
  });

  // ---------- The Channels sidebar card ----------
  // One row per agent, then All agents. On a host without sidebar cards the page is still in navigation.

  const sidebar = ctx.reflect.get("sidebarSections");
  if (sidebar && typeof sidebar.register === "function") {
    let cachedRows = [];
    const rowsNow = () => {
      const next = [
        ...readRoster().agents.map((agent) => ({ id: agent.pubkey, label: agent.name })),
        { id: "__all__", label: "All agents" },
      ];
      if (JSON.stringify(next) !== JSON.stringify(cachedRows)) cachedRows = next;
      return cachedRows;
    };
    const icon = h(
      "svg",
      {
        width: 16,
        height: 16,
        viewBox: "0 0 16 16",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.4,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": true,
      },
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
          ...(row && row.id && row.id !== "__all__" ? { route: { version: 1, params: { agent: row.id } } } : {}),
        }),
      });
      if (typeof off === "function" && typeof ctx.effect === "function") ctx.effect(() => off);
    } catch {
      // The page is still in navigation.
    }
  }
}
