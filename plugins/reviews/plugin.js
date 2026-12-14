// Reviews: a Buzz plugin. API v1 module: plain JS, no build, no imports, no
// network of its own. React comes from ctx.react.
//
// Ported from Black 4's Reviews (joeyblack4/black4-buzz, src/reviews and the
// Zoom part of kit/buzz-ui.js from our fork's branch buzz-build/da333031),
// Apache-2.0. Changed: Black 4 keeps its review queue, captures and decisions
// on its own servers behind a sign-in; this copy keeps them in the canvas of
// the community's #reviews channel instead, so it needs no account. The
// screens are rewritten for that; the zoom is Black 4's kit Zoom, unchanged in
// behaviour.
//
// Storage: one marked section in the #reviews canvas, one readable line and one
// JSON comment per review. Agents file a review by adding a line with
// `buzz canvas set`; a person decides it here. The format is in the README.
export const inject = ["react", "pages", "relay", "navigation"];

// ---------- Data: the reviews section (pure, so the self-check can run it) ----------

const BEGIN = "<!-- nexus.reviews v1 -->";
const END = "<!-- /nexus.reviews -->";
const ENTRY = "<!-- review-item ";
const STATUS_LABEL = { open: "Waiting", approved: "Approved", changes: "Changes asked" };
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
  if (!["page", "media"].includes(kind) || !(status in STATUS_LABEL)) return null;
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
const summaryLine = (item) =>
  `- **${STATUS_LABEL[item.status]}** · ${escapeMarkdown(item.title)}${item.by ? ` · ${escapeMarkdown(item.by)}` : ""}`;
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
    throw new Error(`Someone else already marked this review ${STATUS_LABEL[current.status].toLowerCase()}.`);
  const next = { ...current, status };
  if (status === "open") delete next.decision;
  else next.decision = decision;
  return items.map((item) => (item.id === id ? next : item));
};

export const reviewsFormat = { BEGIN, END, ENTRY, cleanItem, parseReviews, renderSection, decide };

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
    linkButton: { font: "inherit", background: "none", border: 0, padding: 0, color: "var(--text-link)", cursor: "pointer" },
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

  function Zoom({ src, alt, zoom, onZoom }) {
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

  // ---------- The page ----------

  function ReviewsPage(props) {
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
    const settling = !home && mine.some(isHome);

    const open = useCallback(
      (target) => {
        if (!viewer || !origin) return;
        void ctx.navigation.open({ version: 1, kind: "conversation", scope: { viewer, communityOrigin: origin }, ...target });
      },
      [viewer, origin],
    );

    let body;
    if (!ready)
      body = h(
        "p",
        { role: "status", style: styles.muted },
        state.status === "error"
          ? `Can't reach the community right now${state.error ? `: ${state.error}` : ""}. Buzz keeps retrying.`
          : "Connecting to the community...",
      );
    else if (!session || !session.canvas)
      body = h("p", { role: "status", style: styles.muted }, "This version of Buzz doesn't give plugins channel canvases, so Reviews can't load.");
    else if (home)
      body = h(ReviewsBoard, {
        key: `${state.scope}:${state.generation}:${home.id}`,
        canvas: session.canvas,
        channel: home,
        viewer,
        open,
        navigation: props.navigation,
      });
    else if (list.status === "error")
      body = h("p", { role: "alert", style: styles.danger }, `Channels didn't load: ${list.error || "unknown error"}.`);
    else if (list.status !== "ready" || settling) body = h("p", { role: "status", style: styles.muted }, "Loading channels...");
    else body = h(MissingChannel, { session, channels, open });

    return h("section", { style: styles.page, "aria-label": "Reviews" }, body);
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

    const heading = h("h1", { style: { margin: 0 } }, "Reviews");
    if (found.status === "looking")
      return h(React.Fragment, null, heading, h("p", { role: "status", style: styles.muted }, "Looking for the #reviews channel..."));
    if (found.channel)
      return h(
        React.Fragment,
        null,
        heading,
        h("p", { style: styles.muted }, "Reviews live in the canvas of the #reviews channel, which you haven't joined yet. Join it to see and decide them."),
        h("div", { style: styles.row }, h(Button, { variant: "prominent", onClick: () => open({ channelId: found.channel.id }) }, "Open #reviews")),
      );
    const canCreate = session.channelCreation && typeof session.channelCreation.create === "function" && session.channelCreation.available !== false;
    return h(
      React.Fragment,
      null,
      heading,
      h("p", { style: styles.muted }, "This community has no #reviews channel yet. Reviews are kept in that channel's canvas, so everyone who joins it sees the same list."),
      canCreate
        ? h("div", { style: styles.row }, h(Button, { variant: "prominent", loading: creating, onClick: () => void create() }, "Create #reviews"))
        : h("p", { style: styles.faint }, "Ask a community admin to create an open channel named reviews."),
      error ? h("p", { role: "alert", style: styles.danger }, error) : null,
    );
  }

  function ReviewsBoard({ canvas, channel, viewer, open, navigation }) {
    const [parsed, setParsed] = useState(null);
    const [loadError, setLoadError] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [tab, setTab] = useState("open");
    const [picked, setPicked] = useState(null);
    const [view, setView] = useState("both");
    const [zoom, setZoom] = useState(null);
    const [comment, setComment] = useState("");
    const operation = useRef(0);
    const alive = useRef(true);
    const writable = !readOnlyChannel(channel) && canvas.available !== false;
    useEffect(() => () => void (alive.current = false), []);

    const load = useCallback(async () => {
      const generation = ++operation.current;
      try {
        const event = await canvas.read(channel.id);
        if (!alive.current || generation !== operation.current) return;
        setParsed(parseReviews(event ? event.content : ""));
        setLoadError("");
      } catch (reason) {
        if (alive.current && generation === operation.current) setLoadError(messageOf(reason));
      }
    }, [canvas, channel.id]);

    useEffect(() => {
      void load();
    }, [load]);
    // Canvas has no live feed for plugins, so re-read while the page is in view.
    useEffect(() => {
      const tick = () => {
        if (document.visibilityState === "visible" && !busy) void load();
      };
      const timer = setInterval(tick, POLL_MS);
      window.addEventListener("focus", tick);
      return () => {
        clearInterval(timer);
        window.removeEventListener("focus", tick);
      };
    }, [load, busy]);
    useEffect(() => {
      if (!navigation || typeof navigation.onReload !== "function") return undefined;
      return navigation.onReload(() => {
        void load();
        return true;
      });
    }, [navigation, load]);

    const items = parsed && !parsed.error ? parsed.items : [];
    // Newest first.
    const shown = useMemo(
      () =>
        items
          .filter((item) => (tab === "open" ? item.status === "open" : item.status !== "open"))
          .slice()
          .reverse(),
      [items, tab],
    );
    const waiting = items.filter((item) => item.status === "open").length;
    const current = shown.find((item) => item.id === picked) || shown[0] || null;
    const currentId = current ? current.id : null;
    // Pin what is on screen, so a refresh that brings a newer review can't swap it under the person's click.
    useEffect(() => {
      if (currentId && currentId !== picked) setPicked(currentId);
    }, [currentId, picked]);
    useEffect(() => {
      setZoom(null);
      setComment("");
      setError("");
    }, [currentId]);

    const save = async (change) => {
      setBusy(true);
      setError("");
      const generation = ++operation.current;
      try {
        const event = await writeReviews(canvas, channel.id, change);
        if (alive.current && generation === operation.current) setParsed(parseReviews(event ? event.content : ""));
        return true;
      } catch (reason) {
        if (alive.current) setError(messageOf(reason));
        void load();
        return false;
      } finally {
        if (alive.current) setBusy(false);
      }
    };
    const decideCurrent = (status) => {
      if (!current) return;
      const said = comment.trim().slice(0, 1600);
      if (status === "changes" && !said) {
        setError("Say what to change, so the agent knows.");
        return;
      }
      const decision = { by: viewer, at: Math.floor(Date.now() / 1000), ...(said ? { comment: said } : {}) };
      void save(decide(current.id, current.status, status, decision));
    };

    const heading = h(
      "div",
      { style: { ...styles.row, justifyContent: "space-between" } },
      h("h1", { style: { margin: 0 } }, "Reviews"),
      h(
        "div",
        { style: styles.row },
        h(Button, { variant: tab === "open" ? "prominent" : "ghost", "aria-pressed": tab === "open", onClick: () => setTab("open") }, `Waiting (${waiting})`),
        h(Button, { variant: tab === "decided" ? "prominent" : "ghost", "aria-pressed": tab === "decided", onClick: () => setTab("decided") }, `Decided (${items.length - waiting})`),
        h(Button, { variant: "ghost", disabled: busy, onClick: () => void load() }, "Refresh"),
      ),
    );
    const where = h(
      "p",
      { style: styles.faint },
      "Kept in the canvas of ",
      h("button", { type: "button", style: styles.linkButton, onClick: () => open({ channelId: channel.id }) }, `#${channel.name}`),
      ", shared with everyone in the community.",
    );

    if (!parsed)
      return h(
        React.Fragment,
        null,
        heading,
        loadError
          ? h("p", { role: "alert", style: styles.danger }, `Reviews didn't load: ${loadError}`)
          : h("p", { role: "status", style: styles.muted }, "Loading reviews..."),
      );
    if (parsed.error) return h(React.Fragment, null, heading, h("p", { role: "alert", style: styles.danger }, parsed.error));

    const notes = [
      parsed.unreadable.length
        ? h("p", { key: "bad", role: "status", style: styles.danger }, `${parsed.unreadable.length} record${parsed.unreadable.length === 1 ? "" : "s"} in #${channel.name}'s canvas can't be read and ${parsed.unreadable.length === 1 ? "is" : "are"} left as written.`)
        : null,
      !writable ? h("p", { key: "ro", role: "status", style: styles.muted }, "You can read these reviews but not decide them in this channel.") : null,
      error ? h("p", { key: "err", role: "alert", style: styles.danger }, error) : null,
    ];

    if (!shown.length)
      return h(
        React.Fragment,
        null,
        heading,
        ...notes,
        h("p", { style: styles.muted }, tab === "open" ? "Nothing is waiting for a review." : "No decided reviews yet."),
        where,
      );

    const listColumn = h(
      "ul",
      { style: styles.list, "aria-label": tab === "open" ? "Waiting reviews" : "Decided reviews" },
      ...shown.map((item) =>
        h(
          "li",
          { key: item.id },
          h(
            "button",
            { type: "button", style: styles.listItem(item.id === currentId), "aria-current": item.id === currentId ? "true" : undefined, onClick: () => setPicked(item.id) },
            h("span", null, item.title),
            h(
              "span",
              { style: { ...styles.faint, fontSize: "0.8125rem" } },
              [item.kind === "media" ? "Media" : "Page", item.by, item.status !== "open" ? STATUS_LABEL[item.status] : relativeTime(item.createdAt)]
                .filter(Boolean)
                .join(" · "),
            ),
          ),
        ),
      ),
    );

    return h(
      React.Fragment,
      null,
      heading,
      ...notes,
      h("div", { style: styles.split }, listColumn, current ? renderDetail(current) : null),
      where,
    );

    function renderDetail(item) {
      const picture = (label, src) =>
        h(
          "figure",
          { key: label, style: styles.figure, "aria-label": `${label}: ${item.title}` },
          h("figcaption", { style: styles.caption }, label),
          h(
            "div",
            { style: styles.frame },
            src
              ? h(Zoom, { src, alt: `${label}: ${item.title}`, zoom, onZoom: setZoom })
              : h("p", { style: { ...styles.muted, margin: "auto", padding: "var(--space-4, 16px)" } }, label === "Now" ? "Nothing before: this is new." : "No After picture was filed."),
          ),
        );
      const decided = item.status !== "open" && item.decision;
      return h(
        "article",
        { style: { display: "flex", flexDirection: "column", gap: "var(--space-3, 12px)", minWidth: 0 } },
        h("h2", { style: { margin: 0 } }, item.title),
        h(
          "p",
          { style: styles.muted },
          [item.kind === "media" ? "Media" : "Page", item.by ? `from ${item.by}` : "", relativeTime(item.createdAt)].filter(Boolean).join(" · "),
        ),
        item.note ? h("p", { style: { margin: 0, whiteSpace: "pre-wrap" } }, item.note) : null,
        item.page || item.thread
          ? h(
              "div",
              { style: styles.row },
              item.page ? h("a", { href: item.page, target: "_blank", rel: "noreferrer noopener", style: { color: "var(--text-link)" } }, "Open the page") : null,
              item.thread
                ? h(
                    "button",
                    {
                      type: "button",
                      style: styles.linkButton,
                      onClick: () => open({ channelId: item.thread.channel, messageId: item.thread.id, ...(item.thread.root ? { threadRootId: item.thread.root } : {}) }),
                    },
                    "Open the agent's thread",
                  )
                : null,
            )
          : null,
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
        h(
          "div",
          { style: styles.pictures },
          view !== "after" ? picture("Now", item.now) : null,
          view !== "now" ? picture("After", item.after) : null,
        ),
        decided
          ? h(
              "p",
              { role: "status", style: styles.muted },
              `${STATUS_LABEL[item.status]} by ${item.decision.by === viewer ? "you" : `${String(item.decision.by).slice(0, 12)}…`} ${relativeTime(item.decision.at)}${item.decision.comment ? `: "${item.decision.comment}"` : "."}`,
            )
          : null,
        writable
          ? item.status === "open"
            ? h(
                "div",
                { style: { display: "flex", flexDirection: "column", gap: "var(--space-2, 8px)" } },
                h("textarea", {
                  "aria-label": "Comment for the agent",
                  placeholder: "Comment for the agent (needed to request changes)",
                  value: comment,
                  maxLength: 1600,
                  onChange: (event) => setComment(event.target.value),
                  style: styles.textarea,
                }),
                h(
                  "div",
                  { style: styles.row },
                  h(Button, { variant: "prominent", loading: busy, disabled: busy, onClick: () => decideCurrent("approved") }, "Approve"),
                  h(Button, { loading: busy, disabled: busy, onClick: () => decideCurrent("changes") }, "Request changes"),
                ),
              )
            : h("div", { style: styles.row }, h(Button, { variant: "ghost", loading: busy, disabled: busy, onClick: () => decideCurrent("open") }, "Reopen"))
          : null,
      );
    }
  }

  ctx.pages.register({ id: "reviews", title: "Reviews", primary: true, component: ReviewsPage });
}
