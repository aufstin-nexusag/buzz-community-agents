// Agents in this community: a Buzz plugin (API v1, plain JS, no build, no imports, no network).
//
// Buzz's own Agents tab lists only the agents you own. This plugin lists every agent in the community you
// have open, whoever runs it, in a sidebar card and a page, with a button to ask each one in a channel you
// share with it. It reads Buzz's own community session (the relay's profiles and channels) and needs no
// other sign-in or server. It never posts, joins or changes anything. Whether an agent answers you is still
// that agent's own choice.
export const inject = ["react", "pages", "navigation", "relay"];

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;
  const PLUGIN_ID = (ctx.pluginOwner && ctx.pluginOwner.id) || "communityagents.roster";
  const PAGE_ID = "community-agents";
  const AGENT_KEY = /^[0-9a-f]{64}$/;
  // Asks go in #agents. #general is the whole community's room, and direct messages aren't "a channel to ask in".
  const NEVER_ASK_IN = /^(general|dm)$/i;
  const RELOAD_AFTER_MS = 60000;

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
  const loads = new WeakMap(); // session -> { at, channels, agents, failed }

  const tagOf = (event, name) => (Array.isArray(event.tags) ? event.tags.find((t) => Array.isArray(t) && t[0] === name) : undefined);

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
      if (!event || event.kind !== 0 || !AGENT_KEY.test(event.pubkey)) continue;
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

  // Buzz takes at most 500 events per relay read, so a read pages back by created_at, up to MAX_PAGES pages.
  const PAGE = 500;
  const MAX_PAGES = 8;

  function loadCommunity(session) {
    if (!session || typeof session.readRemote !== "function") return;
    const last = loads.get(session);
    if (last && Date.now() - last.at < RELOAD_AFTER_MS) return;
    const channelsSoFar = last ? last.channels : [];
    const agentsSoFar = last ? last.agents : new Map();
    loads.set(session, { at: Date.now(), channels: channelsSoFar, agents: agentsSoFar, failed: last ? last.failed : false });
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 30000) : null;
    const readAll = async (filter) => {
      const events = new Map();
      let until;
      for (let page = 0; page < MAX_PAGES; page++) {
        const batch = await session.readRemote([{ ...filter, limit: PAGE, ...(until === undefined ? {} : { until }) }], {
          priority: "background",
          ...(controller ? { signal: controller.signal } : {}),
        });
        const list = Array.isArray(batch) ? batch : [];
        const before = events.size;
        for (const event of list) if (event && event.id) events.set(event.id, event);
        if (list.length < PAGE || events.size === before) break;
        until = Math.min(...list.map((event) => Number(event.created_at) || 0));
      }
      return [...events.values()];
    };
    // Reading the profiles puts them in Buzz's own cache; the channel events are kept here.
    Promise.allSettled([
      readAll({ kinds: [0] }),
      readAll({ kinds: [39000, 39002] }),
    ]).then(([profiles, channels]) => {
      if (timer) clearTimeout(timer);
      loads.set(session, {
        at: Date.now(),
        channels: channels.status === "fulfilled" ? relayChannels(channels.value) : channelsSoFar,
        agents: profiles.status === "fulfilled" ? relayAgents(profiles.value) : agentsSoFar,
        failed: profiles.status === "rejected" || channels.status === "rejected",
      });
      notifyAll();
    });
  }

  /** Channels where the viewer can ask the agent, #agents first. Buzz's own list holds the channels the viewer has
   * joined; the relay's adds public ones they haven't, offered as join: true. Never #general or a direct message. */
  function askChannels(listed, fromRelay, pubkey, viewer) {
    const usable = [];
    const seen = new Set();
    const consider = (c, fromList) => {
      if (!c || !c.id || seen.has(c.id) || !Array.isArray(c.members) || !c.members.includes(pubkey)) return;
      seen.add(c.id);
      const name = typeof c.name === "string" ? c.name.trim() : "";
      if (!name || NEVER_ASK_IN.test(name) || c.archived || c.cached || c.type === "system" || c.type === "dm") return;
      const joined =
        !viewer || c.members.includes(viewer) || Boolean(c.viewerMembership && c.viewerMembership.joined === true);
      if (joined && (fromList ? !c.readOnly && c.viewerRole !== "guest" : true)) usable.push({ id: c.id, name, join: false });
      else if (!joined && c.visibility === "public" && c.joinRole !== "guest") usable.push({ id: c.id, name, join: true });
    };
    for (const c of listed) consider(c, true);
    for (const c of fromRelay) consider(c, false);
    return usable.sort(
      (a, b) =>
        Number(/^agents$/i.test(b.name)) - Number(/^agents$/i.test(a.name)) ||
        Number(a.join) - Number(b.join) ||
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
    const load = loads.get(session) || {};
    const fromRelay = load.channels || [];
    const agents = [];
    const listAgent = (profile, pubkey) => {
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
        presence: ["online", "away", "offline"].includes(presence) ? presence : undefined,
        askIn: askChannels(channels, fromRelay, pubkey, base.viewer),
      });
    };
    profiles.forEach((profile, pubkey) => {
      if (profile && profile.isAgent && AGENT_KEY.test(pubkey)) listAgent(profile, pubkey);
    });
    // Agents the relay holds that Buzz's profile cache doesn't (evicted, or not loaded yet).
    const listed = new Set(agents.map((agent) => agent.pubkey));
    for (const [pubkey, found] of load.agents || []) {
      if (listed.has(pubkey)) continue;
      const cached = profiles.get ? profiles.get(pubkey) : null;
      if (cached && cached.isAgent === false) continue;
      listAgent({ name: found.name, nameIsFallback: !found.name, picture: found.picture, about: found.about }, pubkey);
    }
    agents.sort((a, b) => a.name.localeCompare(b.name));
    return { ...base, status: "ready", agents, partial: Boolean(load.failed) };
  }

  /** Calls listener when the community, its profiles or its channels change. Returns the unsubscribe. */
  function subscribeRoster(listener) {
    listeners.add(listener);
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
      loadCommunity(session);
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
      listeners.delete(listener);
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
    const ref = React.useRef(null);
    React.useEffect(() => {
      if (focused && ref.current && typeof ref.current.scrollIntoView === "function") {
        ref.current.scrollIntoView({ block: "center" });
      }
    }, [focused]);
    // Opening the channel leaves this page, so anything to say about the ask is shown before the click.
    const ask = async (channel) => {
      setBusy(true);
      onNote("");
      try {
        await openChannel(roster, channel.id);
      } catch (error) {
        onNote(String((error && error.message) || error));
      } finally {
        setBusy(false);
      }
    };
    const first = agent.askIn[0];
    return h(
      "article",
      {
        ref,
        className: "ui-card",
        style: {
          ...styles.card,
          ...(focused ? { outline: "2px solid var(--text-categorical-green)", outlineOffset: "-2px" } : {}),
        },
        "aria-label": agent.name,
        "aria-current": focused ? "true" : undefined,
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
      rowsBox([["Run by", agent.ownerName || "Not known"]]),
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
        : h("p", { style: styles.faint }, "It isn't in #agents or another channel you can ask in. Ask whoever runs it to add it to #agents."),
      first
        ? h(
            "p",
            { style: styles.faint },
            first.join
              ? `Opens #${first.name}: join it there, then type @${agent.name} and your ask.`
              : `Opens #${first.name}: type @${agent.name} and your ask.`,
          )
        : null,
    );
  }

  /** The agent a sidebar row asked to show: from the page's route prop, or from Buzz's navigation entry. */
  function focusedAgent(props) {
    const fromProps = props && props.route && props.route.params ? props.route.params.agent : undefined;
    if (fromProps) return fromProps;
    try {
      const entry = ctx.navigation.snapshot ? ctx.navigation.snapshot().entry : null;
      const target = entry && entry.target;
      if (target && target.kind === "page" && target.pageId === PAGE_ID && target.route && target.route.params) {
        return target.route.params.agent;
      }
    } catch {
      // An older host without a navigation snapshot.
    }
    return undefined;
  }

  function CommunityAgents(props) {
    const roster = useRoster();
    const [, setNavTick] = React.useState(0);
    React.useEffect(() => {
      if (typeof ctx.navigation.subscribe !== "function") return undefined;
      const off = ctx.navigation.subscribe(() => setNavTick((n) => n + 1));
      return typeof off === "function" ? off : undefined;
    }, []);
    const focus = focusedAgent(props);
    const [note, setNote] = React.useState("");
    // One group per owner: your own first, then the owners with the most agents.
    const owners = new Map();
    for (const agent of roster.agents) {
      const key = agent.ownerName || "Owner not known";
      if (!owners.has(key)) owners.set(key, []);
      owners.get(key).push(agent);
    }
    const groups = [...owners.entries()].sort(
      ([a, listA], [b, listB]) => Number(b === "You") - Number(a === "You") || listB.length - listA.length || a.localeCompare(b),
    );
    const group = (owner, list) =>
      h(
        "section",
        { key: owner, "aria-label": owner, style: { display: "flex", flexDirection: "column", gap: "var(--space-3, 12px)" } },
        h("h2", { style: styles.h2 }, `${owner === "You" ? "Yours" : `Run by ${owner}`} (${list.length})`),
        h(
          "div",
          { style: styles.grid },
          ...list.map((agent) => h(AgentCard, { key: agent.pubkey, agent, roster, focused: agent.pubkey === focus, onNote: setNote })),
        ),
      );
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
      roster.partial
        ? h(
            "p",
            { role: "status", style: styles.muted },
            "Buzz couldn't read the whole community just now, so some agents or channels may be missing. Open this page again in a minute to retry.",
          )
        : null,
      roster.status !== "ready"
        ? h("p", { style: styles.muted }, "Buzz is still connecting to this community.")
        : roster.agents.length === 0
          ? h("p", { style: styles.muted }, "No agents in this community yet.")
          : null,
      ...groups.map(([owner, list]) => group(owner, list)),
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
