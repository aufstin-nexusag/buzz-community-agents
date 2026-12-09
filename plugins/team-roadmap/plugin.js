// Team roadmap: a Buzz plugin. API v1 module: plain JS, no build,
// no imports, no network. React comes from ctx.react.
//
// Storage: the cards live in the canvas of the community's #roadmap channel.
// Canvas is Buzz's own shared Markdown note for a channel: every member reads
// the same document from the relay, each save is a new revision (Canvas
// history keeps the old ones), and a save names the revision it replaces, so
// two people saving at once cannot silently overwrite each other.
//
// The cards use the same section format as Black 4's Roadmap plugin
// (black4.roadmap, Apache-2.0): a marked section with
// one readable line and one JSON comment per card. So both plugins read and
// write one shared roadmap instead of two. This plugin adds a card's linked
// channel as extra fields (channelId, channelName), which that format keeps.
export const inject = ["react", "pages", "relay", "navigation"];

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;
  const {
    useCallback,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
  } = React;

  const CHANNEL_NAME = "roadmap";
  const CHANNEL_DESCRIPTION =
    "Team roadmap. The Team roadmap page keeps its cards in this channel's canvas.";
  const POLL_MS = 30000;
  const COLUMNS = [
    { id: "now", title: "Now" },
    { id: "next", title: "Next" },
    { id: "later", title: "Later" },
    { id: "done", title: "Done" },
  ];
  const COLUMN_IDS = COLUMNS.map((column) => column.id);
  const BEGIN = "<!-- black4.roadmap v1 -->";
  const END = "<!-- /black4.roadmap -->";
  const ENTRY = "<!-- roadmap-card ";
  const HEX = /^[0-9a-f]{64}$/;
  const CARD_ID = /^(?:[0-9a-f]{64}|[0-9a-f-]{36})$/;
  const LINK_CHANNEL = /^[a-zA-Z0-9_-]{1,128}$/;
  const PRIVATE_TITLE = "Idea from a private chat";
  const WRITER_ROLES = ["owner", "admin", "member"];
  const EMPTY_LIST = Object.freeze({ status: "idle", channels: Object.freeze([]) });
  // ---------- Data: the shared roadmap section ----------

  const wellFormed = (value) =>
    typeof value.toWellFormed === "function" ? value.toWellFormed() : value;
  const cleanTitle = (value) =>
    wellFormed(String(value).trim().replace(/\s+/g, " ").slice(0, 160).trimEnd());
  const cleanDetails = (value) =>
    wellFormed(String(value).replace(/\r\n?/g, "\n").trim().slice(0, 1600).trimEnd());
  const lookupText = (value) =>
    String(value).normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
  const named = (card) => !card.privateSource || card.title !== PRIVATE_TITLE;
  const sameTitle = (a, b) => named(a) && named(b) && lookupText(a.title) === lookupText(b.title);
  const summaryOf = (card) => (card.details || "").split("\n")[0];
  const messageOf = (reason) =>
    reason && typeof reason.message === "string" ? reason.message : String(reason);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const newId = () =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () =>
          Math.floor(Math.random() * 16).toString(16),
        );

  // The section's Markdown, byte for byte as black4.roadmap writes it.
  const escapeMarkdown = (value) => value.replace(/[\\`*_{}[\]<>#!|~]/g, "\\$&");
  const quoteDetails = (details) =>
    details
      .split(/\r?\n/)
      .map((line) => `> ${escapeMarkdown(line)}`)
      .join("\n");
  const messageLink = ({ channel, id, root }) =>
    `buzz://message?${new URLSearchParams({ channel, id, ...(root && { thread: root }) })}`;
  function renderSection(cards) {
    const groups = COLUMNS.map((column) =>
      [
        `### ${column.title}`,
        ...cards
          .filter((card) => card.column === column.id)
          .map((card) => {
            const links = [
              card.source && `[Source](${messageLink(card.source)})`,
              card.work && `[Work chat](${messageLink(card.work)})`,
            ].filter(Boolean);
            // '-' is legal in URLs but not inside an HTML comment pair.
            const record = encodeURIComponent(JSON.stringify(card)).replaceAll("-", "%2D");
            return [
              `- ${escapeMarkdown(card.title)}${links.length ? ` · ${links.join(" · ")}` : ""}`,
              card.details && `\n${quoteDetails(card.details)}`,
              `\n${ENTRY}${record} -->`,
            ]
              .filter(Boolean)
              .join("\n");
          }),
      ].join("\n\n"),
    );
    return [BEGIN, "## Roadmap", ...groups, END].join("\n\n");
  }

  const linkOk = (value) =>
    !!value &&
    typeof value.channel === "string" &&
    LINK_CHANNEL.test(value.channel) &&
    HEX.test(value.id) &&
    (!value.root || HEX.test(value.root));
  const validCard = (card) =>
    !!card &&
    typeof card === "object" &&
    typeof card.id === "string" &&
    CARD_ID.test(card.id) &&
    COLUMN_IDS.includes(card.column) &&
    typeof card.title === "string" &&
    !!card.title &&
    cleanTitle(card.title) === card.title &&
    typeof card.details === "string" &&
    cleanDetails(card.details) === card.details &&
    (!card.source || linkOk(card.source)) &&
    (!card.work || linkOk(card.work)) &&
    (!card.command || HEX.test(card.command)) &&
    (!card.privateSource || card.privateSource === true);

  /** { cards, missing, write } for a canvas, where `missing` means it has no
   * roadmap section yet and `write(cards)` keeps everything outside the
   * section. { error } when the section was edited by hand: nothing writes then. */
  function parseCanvas(content) {
    const all = typeof content === "string" ? content : "";
    const first = all.indexOf(BEGIN);
    const last = all.indexOf(END);
    if (first === -1 && last === -1)
      return {
        cards: [],
        missing: true,
        write: (cards) => `${all}${all ? "\n\n" : ""}${renderSection(cards)}\n`,
      };
    const broken = {
      error:
        "The Roadmap section in the #roadmap canvas was edited by hand, so it can't be read safely. Restore its last good version from Canvas history.",
    };
    if (
      first === -1 ||
      last < first ||
      all.indexOf(BEGIN, first + 1) !== -1 ||
      all.indexOf(END, last + 1) !== -1
    )
      return broken;
    const section = all.slice(first, last + END.length);
    const cards = [];
    const seen = new Set();
    for (const line of section.split("\n")) {
      if (!line.startsWith(ENTRY)) continue;
      if (!line.endsWith(" -->")) return broken;
      let card;
      try {
        card = JSON.parse(decodeURIComponent(line.slice(ENTRY.length, -4)));
      } catch {
        return broken;
      }
      if (!validCard(card) || seen.has(card.id)) return broken;
      seen.add(card.id);
      cards.push(card);
    }
    if (renderSection(cards) !== section) return broken;
    return {
      cards,
      missing: false,
      write: (next) => all.slice(0, first) + renderSection(next) + all.slice(last + END.length),
    };
  }

  const columnCards = (cards, column) => cards.filter((card) => card.column === column);

  // Each change maps the current cards (in board order) to the next cards, or
  // null for no change. They are idempotent (cards carry their own id), so a
  // retry after a conflict never doubles a card.
  function moveCards(cards, id, column, beforeId) {
    const current = cards.find((card) => card.id === id);
    if (!current) throw new Error("That card is no longer on the roadmap.");
    if (beforeId === id) return null;
    const updated = current.column === column ? current : { ...current, column };
    const rest = cards.filter((card) => card.id !== id);
    let at = rest.length;
    if (beforeId) {
      const index = rest.findIndex((card) => card.id === beforeId && card.column === column);
      if (index >= 0) at = index;
    } else {
      let lastInColumn = -1;
      rest.forEach((card, index) => {
        if (card.column === column) lastInColumn = index;
      });
      if (lastInColumn >= 0) at = lastInColumn + 1;
    }
    const next = [...rest.slice(0, at), updated, ...rest.slice(at)];
    return next.length === cards.length && next.every((card, index) => card === cards[index])
      ? null
      : next;
  }
  const changes = {
    add: (card) => (cards) => {
      if (cards.some((item) => item.id === card.id)) return null;
      if (cards.some((item) => sameTitle(item, card)))
        throw new Error("A card with that title is already on the roadmap.");
      return [...cards, card];
    },
    edit: (id, fields) => (cards) => {
      const current = cards.find((card) => card.id === id);
      if (!current) throw new Error("That card is no longer on the roadmap.");
      const next = { ...current, title: fields.title, details: fields.details };
      delete next.channelId;
      delete next.channelName;
      if (fields.channelId) next.channelId = fields.channelId;
      if (fields.channelName) next.channelName = fields.channelName;
      if (
        lookupText(current.title) !== lookupText(next.title) &&
        cards.some((card) => card.id !== id && sameTitle(card, next))
      )
        throw new Error("A card with that title is already on the roadmap.");
      const edited = cards.map((card) => (card.id === id ? next : card));
      return fields.column && fields.column !== current.column
        ? moveCards(edited, id, fields.column, null) || edited
        : edited;
    },
    move: (id, column, beforeId) => (cards) => moveCards(cards, id, column, beforeId),
    remove: (id) => (cards) =>
      cards.some((card) => card.id === id) ? cards.filter((card) => card.id !== id) : null,
  };

  /** Reads the newest canvas, applies `change` and saves it as the next
   * revision. Retries only a proven refusal: someone else saved first, or a
   * save within the same second. Anything else stays with Buzz's own outbox. */
  async function writeRoadmap(canvas, channelId, change) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const head = await canvas.read(channelId);
      const parsed = parseCanvas(head ? head.content : "");
      if (parsed.error) throw new Error(parsed.error);
      const next = change(parsed.cards, parsed.missing);
      if (!next) return head || null;
      const content = parsed.write(next);
      if (head && content === head.content) return head;
      const sameSecond = head ? (head.created_at + 1) * 1000 - Date.now() : 0;
      if (sameSecond > 2200) throw new Error("The canvas clock is ahead. Try again in a moment.");
      if (sameSecond > 0) await sleep(sameSecond);
      try {
        return await canvas.save(channelId, content, head ? head.id : undefined, {
          preserveApproval: true,
        });
      } catch (reason) {
        const said = messageOf(reason);
        const retry =
          (reason && reason.name === "CanvasConflictError") ||
          said.startsWith("conflict:") ||
          /wait a second/i.test(said);
        if (!retry || attempt === 3) throw reason;
        await sleep(250 + attempt * 250);
      }
    }
    throw new Error("The roadmap kept changing while saving. Refresh it and try again.");
  }

  // ---------- Channels ----------

  const isRoadmap = (channel) =>
    !!channel &&
    typeof channel.name === "string" &&
    channel.name.replace(/^#/, "").trim().toLowerCase() === CHANNEL_NAME;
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
      .filter(isRoadmap)
      .sort(
        (a, b) =>
          (a.createdAt || Infinity) - (b.createdAt || Infinity) || a.id.localeCompare(b.id),
      )[0];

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
    columnHead: { display: "flex", alignItems: "center", gap: "var(--space-2, 8px)" },
    count: {
      fontSize: "0.8125rem",
      color: "var(--text-secondary)",
      background: "var(--surface-panel)",
      border: "1px solid var(--border-primary)",
      borderRadius: "var(--radius-pill, 999px)",
      padding: "0 var(--space-2, 8px)",
      lineHeight: 1.6,
    },
    select: {
      font: "inherit",
      color: "var(--text-primary)",
      background: "var(--surface-panel)",
      border: "1px solid var(--border-prominent)",
      borderRadius: "var(--radius-control, 20px)",
      padding: "var(--space-2, 8px) var(--space-3, 12px)",
      width: "100%",
      boxSizing: "border-box",
    },
    label: {
      display: "flex",
      flexDirection: "column",
      gap: "var(--space-1, 4px)",
      color: "var(--text-secondary)",
    },
    linkButton: {
      font: "inherit",
      background: "none",
      border: 0,
      padding: 0,
      color: "var(--text-link)",
      cursor: "pointer",
      textAlign: "start",
    },
    tags: { display: "flex", flexWrap: "wrap", gap: "var(--space-1, 4px) var(--space-3, 12px)", fontSize: "0.875rem" },
  };

  const icon = (paths) =>
    h(
      "svg",
      {
        width: 16,
        height: 16,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 2,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
        focusable: "false",
      },
      ...paths.map((d, key) => h("path", { key, d })),
    );
  const plusIcon = () => icon(["M12 5v14", "M5 12h14"]);
  const refreshIcon = () => icon(["M21 12a9 9 0 1 1-3-6.7L21 8", "M21 3v5h-5"]);

  // Plain-element stand-ins for hosts without the `ui` service. Defined once,
  // so React keeps their identity between renders.
  const fallback = {
    Button: (props) =>
      h(
        "button",
        {
          type: props.type || "button",
          form: props.form,
          disabled: props.disabled || props.loading,
          onClick: props.onClick,
          title: props.title,
          "aria-label": props["aria-label"],
        },
        props.children,
      ),
    Input: (props) =>
      h("input", {
        value: props.value,
        maxLength: props.maxLength,
        placeholder: props.placeholder,
        "aria-label": props["aria-label"],
        onChange: (event) => props.onValueChange && props.onValueChange(event.target.value),
        style: styles.select,
      }),
    Field: (props) =>
      h(
        "label",
        { style: styles.label },
        props.label,
        props.children,
        props.error
          ? h("span", { style: styles.danger }, props.error)
          : props.description
            ? h("span", { style: styles.faint }, props.description)
            : null,
      ),
    Dialog: (props) =>
      props.open
        ? h(
            "section",
            {
              className: "ui-card",
              role: "dialog",
              "aria-label": typeof props.title === "string" ? props.title : undefined,
              style: {
                padding: "var(--space-4, 16px)",
                display: "flex",
                flexDirection: "column",
                gap: "var(--space-3, 12px)",
              },
            },
            h("h2", { style: { margin: 0 } }, props.title),
            props.description ? h("p", { style: styles.muted }, props.description) : null,
            props.children,
            h("div", { style: styles.row }, props.actions),
          )
        : null,
    Menu: (props) =>
      h(
        "select",
        {
          "aria-label": props["aria-label"] || props.label,
          value: "",
          disabled: props.disabled,
          style: { ...styles.select, width: "auto" },
          onChange: (event) => {
            const item = props.items[Number(event.target.value)];
            if (item && !item.disabled) item.onSelect();
          },
        },
        h("option", { value: "" }, props.label || "Actions"),
        ...props.items.map((item, index) =>
          h("option", { key: item.label, value: String(index), disabled: item.disabled }, item.label),
        ),
      ),
  };
  function controls() {
    const ui = ctx.reflect.get("ui") || {};
    return {
      Button: ui.Button || fallback.Button,
      Input: ui.Input || fallback.Input,
      Field: ui.Field || fallback.Field,
      Dialog: ui.Dialog || fallback.Dialog,
      Menu: ui.Menu || fallback.Menu,
    };
  }

  function relativeTime(seconds) {
    if (!Number.isFinite(seconds)) return "";
    const gap = Math.max(0, Date.now() / 1000 - seconds);
    if (gap < 60) return "just now";
    if (gap < 3600) return `${Math.floor(gap / 60)} min ago`;
    if (gap < 86400) return `${Math.floor(gap / 3600)} h ago`;
    return new Date(seconds * 1000).toLocaleDateString();
  }

  // ---------- The page ----------

  function RoadmapPage(props) {
    const state = useSyncExternalStore(ctx.relay.subscribe, ctx.relay.snapshot);
    const ready = state.status === "ready";
    const session = state.session;
    const viewer = state.viewer || (session && session.viewer) || "";
    const origin =
      state.origin || (state.scope && viewer ? state.scope.slice(0, -(viewer.length + 1)) : "");
    const channels = session && session.channels;
    const subscribeList = useCallback(
      (listener) =>
        channels && typeof channels.subscribeList === "function"
          ? channels.subscribeList(listener)
          : () => {},
      [channels],
    );
    const readList = useCallback(
      () => (channels && typeof channels.list === "function" ? channels.list() : EMPTY_LIST),
      [channels],
    );
    const list = useSyncExternalStore(subscribeList, readList);
    useEffect(() => {
      if (ready && channels && typeof channels.ensureList === "function") channels.ensureList();
    }, [ready, channels]);

    const mine = useMemo(
      () =>
        (list.channels || [])
          .filter((channel) => ordinary(channel) && joined(channel, viewer))
          .sort((a, b) => a.name.localeCompare(b.name)),
      [list, viewer],
    );
    const home = useMemo(() => pickHome(mine.filter((channel) => !channel.metadataPending)), [mine]);
    // A #roadmap whose details are still arriving: wait rather than offer a second one.
    const settling = !home && mine.some(isRoadmap);

    const open = useCallback(
      (target) => {
        if (!viewer || !origin) return;
        void ctx.navigation.open({
          version: 1,
          kind: "conversation",
          scope: { viewer, communityOrigin: origin },
          ...target,
        });
      },
      [viewer, origin],
    );

    let body;
    if (!ready) {
      body = h(
        "p",
        { role: "status", style: styles.muted },
        state.status === "error"
          ? `Can't reach the community right now${state.error ? `: ${state.error}` : ""}. Buzz keeps retrying.`
          : "Connecting to the community...",
      );
    } else if (!session || !session.canvas) {
      body = h(
        "p",
        { role: "status", style: styles.muted },
        "This version of Buzz doesn't give plugins channel canvases, so the roadmap can't load.",
      );
    } else if (home) {
      body = h(RoadmapBoard, {
        key: `${state.scope}:${state.generation}:${home.id}`,
        canvas: session.canvas,
        channel: home,
        channels: mine,
        open,
        navigation: props.navigation,
      });
    } else if (list.status === "error") {
      body = h("p", { role: "alert", style: styles.danger }, `Channels didn't load: ${list.error || "unknown error"}.`);
    } else if (list.status !== "ready" || settling) {
      body = h("p", { role: "status", style: styles.muted }, "Loading channels...");
    } else {
      body = h(MissingChannel, { session, channels, open });
    }

    return h("section", { style: styles.page, "aria-label": "Team roadmap" }, body);
  }

  function MissingChannel({ session, channels, open }) {
    const { Button } = controls();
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
          if (controller.signal.aborted) return;
          const listed = ((result && result.channels) || []).filter(ordinary);
          setFound({ status: "done", channel: pickHome(listed) || null });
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
        await session.channelCreation.create({
          name: CHANNEL_NAME,
          description: CHANNEL_DESCRIPTION,
          visibility: "open",
        });
        if (typeof channels.refreshList === "function") channels.refreshList();
      } catch (reason) {
        setError(messageOf(reason));
      } finally {
        setCreating(false);
      }
    };

    const heading = h("h1", { style: { margin: 0 } }, "Team roadmap");
    if (found.status === "looking")
      return h(
        React.Fragment,
        null,
        heading,
        h("p", { role: "status", style: styles.muted }, "Looking for the #roadmap channel..."),
      );
    if (found.channel)
      return h(
        React.Fragment,
        null,
        heading,
        h(
          "p",
          { style: styles.muted },
          "The roadmap lives in the canvas of the #roadmap channel, which you haven't joined yet. Join it to see and edit the roadmap.",
        ),
        h(
          "div",
          { style: styles.row },
          h(Button, { variant: "prominent", onClick: () => open({ channelId: found.channel.id }) }, "Open #roadmap"),
        ),
      );
    const canCreate =
      session.channelCreation &&
      typeof session.channelCreation.create === "function" &&
      session.channelCreation.available !== false;
    return h(
      React.Fragment,
      null,
      heading,
      h(
        "p",
        { style: styles.muted },
        "This community has no #roadmap channel yet. The roadmap keeps its cards in that channel's canvas, so everyone who joins it sees the same board.",
      ),
      canCreate
        ? h(
            "div",
            { style: styles.row },
            h(Button, { variant: "prominent", loading: creating, onClick: () => void create() }, "Create #roadmap"),
          )
        : h("p", { style: styles.faint }, "Ask a community admin to create an open channel named roadmap."),
      error ? h("p", { role: "alert", style: styles.danger }, error) : null,
    );
  }

  function RoadmapBoard({ canvas, channel, channels, open, navigation }) {
    const { Button, Menu, Dialog } = controls();
    const [head, setHead] = useState(undefined);
    const [parsed, setParsed] = useState(null);
    const [loadError, setLoadError] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [view, setView] = useState("board");
    const [dialog, setDialog] = useState(null);
    const [deleting, setDeleting] = useState(null);
    const [dragging, setDragging] = useState(null);
    const [over, setOver] = useState(null);
    const operation = useRef(0);
    const pending = useRef(0);
    const failed = useRef(false);
    const queue = useRef(Promise.resolve());
    const alive = useRef(true);
    const readOnly = readOnlyChannel(channel);
    const writable = !readOnly && canvas.available !== false;

    useEffect(
      () => () => {
        alive.current = false;
      },
      [],
    );

    const adopt = useCallback((event) => {
      setHead(event || null);
      setParsed(parseCanvas(event ? event.content : ""));
    }, []);

    const load = useCallback(async () => {
      const generation = ++operation.current;
      try {
        const event = await canvas.read(channel.id);
        if (!alive.current || generation !== operation.current) return;
        adopt(event);
        setLoadError("");
      } catch (reason) {
        if (alive.current && generation === operation.current) setLoadError(messageOf(reason));
      }
    }, [canvas, channel.id, adopt]);

    // Saves run one at a time. Each shows at once, and the saved revision
    // replaces it once no other save is waiting behind it.
    const run = useCallback(
      (change) => {
        pending.current += 1;
        setBusy(true);
        setError("");
        setParsed((current) => {
          if (!current || current.error) return current;
          try {
            const next = change(current.cards, current.missing);
            return next ? { ...current, cards: next, missing: false } : current;
          } catch {
            return current;
          }
        });
        const task = queue.current.then(async () => {
          const generation = ++operation.current;
          try {
            const event = await writeRoadmap(canvas, channel.id, change);
            if (alive.current && pending.current === 1 && generation === operation.current) adopt(event);
          } catch (reason) {
            failed.current = true;
            if (alive.current) setError(messageOf(reason));
          } finally {
            pending.current -= 1;
            if (alive.current && pending.current === 0) {
              setBusy(false);
              if (failed.current) {
                failed.current = false;
                void load();
              }
            }
          }
        });
        queue.current = task;
        return task;
      },
      [canvas, channel.id, adopt, load],
    );

    useEffect(() => {
      void load();
    }, [load]);

    // Canvas has no live feed for plugins, so re-read while the page is in view.
    useEffect(() => {
      const tick = () => {
        if (document.visibilityState === "visible" && pending.current === 0) void load();
      };
      const timer = setInterval(tick, POLL_MS);
      window.addEventListener("focus", tick);
      return () => {
        clearInterval(timer);
        window.removeEventListener("focus", tick);
      };
    }, [load]);

    // Reload Buzz (Ctrl+R) on this page re-reads the roadmap instead.
    useEffect(() => {
      if (!navigation || typeof navigation.onReload !== "function") return undefined;
      return navigation.onReload(() => {
        void load();
        return true;
      });
    }, [navigation, load]);

    const cards = parsed && !parsed.error && !parsed.missing ? parsed.cards : [];
    const hasBoard = !!parsed && !parsed.error;

    // ----- Render helpers (plain functions, so elements keep their identity) -----

    const resolveChannel = (card) => {
      if (typeof card.channelId === "string") {
        const byId = channels.find((item) => item.id === card.channelId);
        if (byId) return byId;
      }
      if (typeof card.channelName === "string" && card.channelName) {
        const wanted = card.channelName.toLowerCase();
        return channels.find((item) => item.name.toLowerCase() === wanted);
      }
      return undefined;
    };

    const openMessage = (link) =>
      open({ channelId: link.channel, messageId: link.id, ...(link.root ? { threadRootId: link.root } : {}) });

    const cardTags = (card) => {
      const found = resolveChannel(card);
      const name = (found && found.name) || (typeof card.channelName === "string" ? card.channelName : "");
      const parts = [];
      if (found)
        parts.push(
          h(
            "button",
            { key: "channel", type: "button", style: styles.linkButton, onClick: () => open({ channelId: found.id }), title: `Open #${name}` },
            `#${name}`,
          ),
        );
      else if (name)
        parts.push(
          h("span", { key: "channel", style: styles.faint, title: `You haven't joined a channel named #${name}` }, `#${name}`),
        );
      if (card.source)
        parts.push(h("button", { key: "source", type: "button", style: styles.linkButton, onClick: () => openMessage(card.source) }, "Source"));
      if (card.work)
        parts.push(h("button", { key: "work", type: "button", style: styles.linkButton, onClick: () => openMessage(card.work) }, "Work chat"));
      return parts.length ? h("div", { style: styles.tags }, ...parts) : null;
    };

    const summary = (card) =>
      summaryOf(card)
        ? h("p", { style: { ...styles.muted, overflowWrap: "anywhere" }, title: card.details }, summaryOf(card))
        : null;

    const actionsMenu = (card) =>
      h(Menu, {
        "aria-label": `Actions for ${card.title}`,
        align: "end",
        disabled: !writable,
        items: [
          { label: "Edit card", onSelect: () => setDialog({ mode: "edit", card }) },
          ...COLUMNS.filter((column) => column.id !== card.column).map((column) => ({
            label: `Move to ${column.title}`,
            onSelect: () => void run(changes.move(card.id, column.id, null)),
          })),
          { label: "Delete card", tone: "destructive", onSelect: () => setDeleting(card) },
        ],
      });

    const addButton = (column) =>
      h(
        Button,
        {
          variant: "ghost",
          size: "sm",
          disabled: !writable || !hasBoard,
          "aria-label": `New card in ${column.title}`,
          title: `New card in ${column.title}`,
          onClick: () => setDialog({ mode: "new", column: column.id }),
        },
        plusIcon(),
      );

    // Drag and drop. The card menu's Move items do the same without a pointer.
    const dropOn = (column, beforeId) => (event) => {
      event.preventDefault();
      event.stopPropagation();
      const id = dragging || event.dataTransfer.getData("text/plain");
      setDragging(null);
      setOver(null);
      if (!id || id === beforeId || !writable) return;
      if (!cards.some((card) => card.id === id)) return;
      void run(changes.move(id, column, beforeId));
    };
    const overOn = (column, beforeId) => (event) => {
      if (!dragging) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      if (!over || over.column !== column || over.beforeId !== beforeId) setOver({ column, beforeId });
    };

    const boardCard = (card) =>
      h(
        "article",
        {
          key: card.id,
          className: "ui-card",
          draggable: writable,
          "aria-label": card.title,
          onDragStart: (event) => {
            event.dataTransfer.setData("text/plain", card.id);
            event.dataTransfer.effectAllowed = "move";
            setDragging(card.id);
          },
          onDragEnd: () => {
            setDragging(null);
            setOver(null);
          },
          onDragOver: overOn(card.column, card.id),
          onDrop: dropOn(card.column, card.id),
          style: {
            padding: "var(--space-3, 12px)",
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-1, 4px)",
            cursor: writable ? "grab" : "default",
            opacity: dragging === card.id ? 0.5 : 1,
            boxShadow: over && over.beforeId === card.id ? "0 -3px 0 0 var(--border-focus)" : undefined,
          },
        },
        h(
          "div",
          { style: { display: "flex", alignItems: "flex-start", gap: "var(--space-2, 8px)" } },
          h("strong", { style: { flex: 1, minWidth: 0, overflowWrap: "anywhere", color: "var(--text-primary)" } }, card.title),
          actionsMenu(card),
        ),
        summary(card),
        cardTags(card),
      );

    const boardColumn = (column) => {
      const list = columnCards(cards, column.id);
      const target = over && over.column === column.id && !over.beforeId;
      return h(
        "section",
        {
          key: column.id,
          "aria-label": `${column.title}, ${list.length} cards`,
          onDragOver: overOn(column.id, null),
          onDrop: dropOn(column.id, null),
          style: {
            background: "var(--surface-inset)",
            borderRadius: "var(--radius-container, 24px)",
            padding: "var(--space-3, 12px)",
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-2, 8px)",
            minWidth: 0,
            minHeight: "8rem",
            outline: target ? "2px dashed var(--border-focus)" : "none",
            outlineOffset: "-2px",
          },
        },
        h(
          "div",
          { style: styles.columnHead },
          h("h2", { style: { margin: 0, fontSize: "1rem" } }, column.title),
          h("span", { style: styles.count }, String(list.length)),
          h("span", { style: { flex: 1 } }),
          addButton(column),
        ),
        ...list.map(boardCard),
        list.length
          ? null
          : h("p", { style: { ...styles.faint, fontSize: "0.875rem" } }, writable ? "No cards. Drop one here." : "No cards."),
      );
    };

    const listSection = (column) => {
      const list = columnCards(cards, column.id);
      return h(
        "section",
        {
          key: column.id,
          "aria-label": `${column.title}, ${list.length} cards`,
          style: { display: "flex", flexDirection: "column", gap: "var(--space-2, 8px)" },
        },
        h(
          "div",
          { style: styles.columnHead },
          h("h2", { style: { margin: 0, fontSize: "1rem" } }, column.title),
          h("span", { style: styles.count }, String(list.length)),
          h("span", { style: { flex: 1 } }),
          addButton(column),
        ),
        list.length
          ? h(
              "div",
              { className: "ui-card", style: { overflow: "hidden" } },
              ...list.map((card, index) =>
                h(
                  "div",
                  {
                    key: card.id,
                    style: {
                      display: "grid",
                      gridTemplateColumns: "minmax(0, 1fr) auto",
                      alignItems: "start",
                      gap: "var(--space-3, 12px)",
                      padding: "var(--space-3, 12px) var(--space-4, 16px)",
                      borderTop: index ? "1px solid var(--border-primary)" : "none",
                    },
                  },
                  h(
                    "div",
                    { style: { display: "flex", flexDirection: "column", gap: "var(--space-1, 4px)", minWidth: 0 } },
                    h("strong", { style: { overflowWrap: "anywhere" } }, card.title),
                    summary(card),
                    cardTags(card),
                  ),
                  actionsMenu(card),
                ),
              ),
            )
          : h("p", { style: styles.faint }, "No cards."),
      );
    };

    const viewSwitch = h(
      "div",
      {
        role: "group",
        "aria-label": "View",
        style: {
          display: "inline-flex",
          padding: "var(--space-half, 2px)",
          gap: "var(--space-half, 2px)",
          background: "var(--surface-inset)",
          borderRadius: "var(--radius-pill, 999px)",
        },
      },
      ...[
        ["board", "Board"],
        ["list", "List"],
      ].map(([id, label]) =>
        h(
          "button",
          {
            key: id,
            type: "button",
            "aria-pressed": view === id,
            onClick: () => setView(id),
            style: {
              font: "inherit",
              border: 0,
              cursor: "pointer",
              borderRadius: "var(--radius-pill, 999px)",
              padding: "var(--space-1, 4px) var(--space-3, 12px)",
              background: view === id ? "var(--surface-control-selected)" : "transparent",
              color: view === id ? "var(--text-control-selected)" : "var(--text-secondary)",
            },
          },
          label,
        ),
      ),
    );

    let status = null;
    if (parsed && parsed.error) status = h("p", { role: "alert", style: styles.danger }, parsed.error);
    else if (error) status = h("p", { role: "alert", style: styles.danger }, `Not saved: ${error}`);
    else if (loadError) status = h("p", { role: "alert", style: styles.danger }, `The roadmap didn't load: ${loadError}`);
    else if (readOnly)
      status = h("p", { role: "status", style: styles.muted }, "You can read the roadmap but not change it in this channel.");
    else if (canvas.available === false)
      status = h("p", { role: "status", style: styles.muted }, "This community doesn't accept canvas saves, so the roadmap is read-only.");

    let content = null;
    if (parsed && parsed.error) content = null;
    else if (!parsed)
      content = loadError ? null : h("p", { role: "status", style: styles.muted }, "Loading the roadmap...");
    else if (parsed.missing || !cards.length)
      content = h(
        "div",
        { className: "ui-card", style: { padding: "var(--space-4, 16px)", display: "flex", flexDirection: "column", gap: "var(--space-2, 8px)", alignItems: "flex-start" } },
        h("p", { style: styles.muted }, `No cards yet: an admin adds them in #${channel.name}'s canvas${writable ? ", or add one here with New card" : ""}.`),
        writable
          ? h("div", { style: styles.row },
              h(Button, { variant: "prominent", onClick: () => setDialog({ mode: "new", column: "now" }) }, "New card"),
            )
          : null,
      );
    else if (view === "list")
      content = h("div", { style: { display: "flex", flexDirection: "column", gap: "var(--space-5, 20px)" } }, ...COLUMNS.map(listSection));
    else
      content = h(
        "div",
        {
          style: {
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 14rem), 1fr))",
            gap: "var(--space-3, 12px)",
            alignItems: "start",
          },
        },
        ...COLUMNS.map(boardColumn),
      );

    const saved = head && Number.isFinite(head.created_at) ? `Saved ${relativeTime(head.created_at)}.` : "";

    return h(
      React.Fragment,
      null,
      h(
        "header",
        {
          style: {
            display: "flex",
            flexWrap: "wrap",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: "var(--space-3, 12px)",
          },
        },
        h(
          "div",
          { style: { display: "flex", flexDirection: "column", gap: "var(--space-1, 4px)", minWidth: 0 } },
          h("h1", { style: { margin: 0 } }, "Team roadmap"),
          h(
            "p",
            { style: styles.muted },
            "Shared with everyone in the community. Cards are kept in the canvas of ",
            h("button", { type: "button", style: styles.linkButton, onClick: () => open({ channelId: channel.id }) }, `#${channel.name}`),
            ", in the same format as Black 4's Roadmap plugin, so both show one board. ",
            h("span", { style: { color: "var(--text-tertiary)" } }, busy ? "Saving..." : saved),
          ),
        ),
        h(
          "div",
          { style: styles.row },
          viewSwitch,
          h(
            Button,
            { variant: "ghost", "aria-label": "Refresh the roadmap", title: "Refresh the roadmap", disabled: busy, onClick: () => void load() },
            refreshIcon(),
          ),
          h(
            Button,
            { variant: "prominent", disabled: !writable || !hasBoard, onClick: () => setDialog({ mode: "new", column: "now" }) },
            "New card",
          ),
        ),
      ),
      status,
      content,
      dialog
        ? h(CardDialog, {
            key: dialog.mode === "edit" ? `edit:${dialog.card.id}` : `new:${dialog.column}`,
            dialog,
            channels,
            close: () => setDialog(null),
            submit: (fields) => {
              setDialog(null);
              if (dialog.mode === "edit") {
                void run(changes.edit(dialog.card.id, fields));
                return;
              }
              const card = { id: newId(), title: fields.title, details: fields.details, column: fields.column };
              if (fields.channelId) card.channelId = fields.channelId;
              if (fields.channelName) card.channelName = fields.channelName;
              void run(changes.add(card));
            },
          })
        : null,
      h(
        Dialog,
        {
          open: !!deleting,
          onOpenChange: (isOpen) => {
            if (!isOpen) setDeleting(null);
          },
          size: "compact",
          title: "Delete this card?",
          description: deleting
            ? `"${deleting.title}" leaves the roadmap for everyone. Canvas history in #${channel.name} keeps earlier versions.`
            : undefined,
          actions: [
            h(Button, { key: "cancel", onClick: () => setDeleting(null) }, "Cancel"),
            h(
              Button,
              {
                key: "delete",
                variant: "destructive",
                onClick: () => {
                  const card = deleting;
                  setDeleting(null);
                  if (card) void run(changes.remove(card.id));
                },
              },
              "Delete",
            ),
          ],
        },
        null,
      ),
    );
  }

  function CardDialog({ dialog, channels, close, submit }) {
    const { Button, Input, Field, Dialog } = controls();
    const formId = useId();
    const card = dialog.card;
    const ownName = card && typeof card.channelName === "string" ? card.channelName : "";
    const ownId = card && typeof card.channelId === "string" ? card.channelId : "";
    const byName = card && !ownId && ownName
      ? channels.find((item) => item.name.toLowerCase() === ownName.toLowerCase())
      : undefined;
    // The summary is the first line of the card's details; other lines stay.
    const [firstLine, ...moreLines] = card ? card.details.split("\n") : [""];
    const [title, setTitle] = useState(card ? card.title : "");
    const [summaryText, setSummaryText] = useState(firstLine);
    const [column, setColumn] = useState(card ? card.column : dialog.column || "now");
    const [channelChoice, setChannelChoice] = useState(
      ownId || (byName ? byName.id : ownName ? `name:${ownName}` : ""),
    );
    const [attempted, setAttempted] = useState(false);

    const options = channels.map((item) => ({ value: item.id, label: `#${item.name}`, name: item.name }));
    // Keep a card's own channel listed even when this person hasn't joined it.
    if (ownId || ownName) {
      const own = ownId || (byName ? byName.id : `name:${ownName}`);
      if (!options.some((item) => item.value === own))
        options.unshift({ value: own, label: `#${ownName || "linked channel"}`, name: ownName });
    }

    const save = (event) => {
      event.preventDefault();
      setAttempted(true);
      const cleanedTitle = cleanTitle(title);
      if (!cleanedTitle) return;
      const firstPart = summaryText.replace(/\s+/g, " ").trim();
      const details = cleanDetails([firstPart, ...moreLines].join("\n"));
      const picked = options.find((item) => item.value === channelChoice);
      const fields = { title: cleanedTitle, details, column };
      if (picked) {
        if (!picked.value.startsWith("name:")) fields.channelId = picked.value;
        if (picked.name) fields.channelName = picked.name;
      }
      submit(fields);
    };

    return h(
      Dialog,
      {
        open: true,
        onOpenChange: (isOpen) => {
          if (!isOpen) close();
        },
        title: card ? "Edit card" : "New card",
        description: "Everyone in the community sees this card.",
        dismissOnOutsideClick: false,
        actions: [
          h(Button, { key: "cancel", onClick: close }, "Cancel"),
          h(Button, { key: "save", variant: "prominent", type: "submit", form: formId }, card ? "Save card" : "Add card"),
        ],
      },
      h(
        "form",
        { id: formId, onSubmit: save, style: { display: "flex", flexDirection: "column", gap: "var(--space-3, 12px)" } },
        h(
          Field,
          { label: "Title", error: attempted && !cleanTitle(title) ? "Give the card a title." : undefined },
          h(Input, { value: title, onValueChange: setTitle, maxLength: 160 }),
        ),
        h(
          Field,
          {
            label: "Summary",
            description: moreLines.length ? "One line. The card's longer notes stay as they are." : "One line on what it is.",
            optional: true,
          },
          h(Input, { value: summaryText, onValueChange: setSummaryText, maxLength: 280 }),
        ),
        h(
          "label",
          { style: styles.label },
          "Column",
          h(
            "select",
            { value: column, onChange: (event) => setColumn(event.target.value), style: styles.select },
            ...COLUMNS.map((item) => h("option", { key: item.id, value: item.id }, item.title)),
          ),
        ),
        h(
          "label",
          { style: styles.label },
          "Channel (optional)",
          h(
            "select",
            { value: channelChoice, onChange: (event) => setChannelChoice(event.target.value), style: styles.select },
            h("option", { value: "" }, "No channel"),
            ...options.map((item) => h("option", { key: item.value, value: item.value }, item.label)),
          ),
        ),
      ),
    );
  }

  ctx.pages.register({
    id: "roadmap",
    title: "Team roadmap",
    primary: true,
    component: RoadmapPage,
  });
}
