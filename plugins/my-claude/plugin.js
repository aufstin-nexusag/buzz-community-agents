// My Claude agent: a Buzz plugin. API v1 module: plain JS, no build, no imports. React comes from
// ctx.react.
//
// A person runs their own agent on their own computer with the `claude` program and their own
// Claude sign-in. In a private chat with it, and only there, the agent may use that person's own
// claude.ai connectors and Claude settings, once they turn that on.
//
// Ported from Black 4 Local Subscriptions (joeyblack4/black4-buzz, subscriptions/src at 6ae5ef9),
// Apache-2.0. Kept: the Claude provider, its sign-in, models, sessions and queue, and the parts of
// kit/buzz-ui.js its screens use. Changed: only Claude, with its own plugin id and working folders;
// no usage counters, quotas or service for other plugins; the owner access below is ours; another
// plugin can't wake the agent; an agent moved here from another harness keeps its instructions, and new
// instructions start a new session; and a turn without connectors runs with ENABLE_CLAUDEAI_MCP_SERVERS
// set to false, the one difference in how an ordinary turn starts Claude.
export const inject = ["agents", "host", "react", "settingsCards"];

// ---------- Owner access (pure, so a check can run it) ----------
//
// The agent's Settings, "Your private chats with it". A turn widens only when the agent's own owner
// wrote the message that woke it, as a mention, AND the conversation is private with only the owner
// and this agent in it (a 1:1 DM, or a Solo chat with just this agent), so no one else reads it or
// writes in it. Any other turn, and any turn where either can't be told, gets the plugin's usual
// flags. Widened turns keep their own Claude session and their own working folder, only read with
// Buzz's tools, and post only in that chat while it is still private. This keeps owner data from
// leaking by accident; it is not a security boundary.
const CLAUDE_TOOLS = "Read,Glob,Grep,Bash,Edit,Write,WebFetch,WebSearch,mcp__buzz";
const OWNER_TURN_BLOCKED = "mcp__buzz__mem_set,mcp__buzz__self_handoff";

export function ownerTurn(delivery) {
  const trigger = delivery?.trigger;
  const owner = delivery?.agent?.owner;
  const author = trigger?.event?.pubkey;
  return trigger?.type === "mention" && typeof owner === "string" && owner !== "" && author === owner;
}

/** Another plugin's wake says who it speaks for only in its own words, and Black 4 Core sends one for
 * anyone who @mentions the agent. Buzz sets `from` on work the agent handed itself, never on these. */
export function pluginWake(trigger) {
  return trigger?.type === "plugin" && !trigger.from;
}

export function ownerAccessWanted(config) {
  return config?.claudeConnectors === true || ["own", "full"].includes(config?.claudePermissions);
}

/** Reads Buzz's member_list text: one line per member, starting with their key in hex, and a
 * "continue" line when there are more. True only when every line is a member's key and they are
 * exactly the owner, or the owner and this agent. If Buzz changes that text, no turn widens. */
export function membersOnlyOwner(text, owner, self) {
  if (typeof text !== "string") return false;
  const lines = text.split("\n").filter((line) => line.trim());
  if (!lines.length) return false;
  const keys = lines.map((line) => /^([0-9a-f]{64})(?:\s|$)/.exec(line)?.[1]);
  if (keys.some((key) => !key)) return false;
  return keys.includes(owner) && keys.every((key) => key === owner || (typeof self === "string" && self !== "" && key === self));
}

/** Reads Buzz's channel_get text, which starts "<id> <name> (stream, private)". An open channel can be
 * read by the whole community, whoever its members are. A name can hold brackets or a line break, so
 * "open" closing any line counts as open. */
export function channelIsPrivate(text, channel) {
  if (typeof text !== "string" || !text.startsWith(`${channel} `)) return false;
  const flags = /\(([^()\n]*)\)$/.exec(text.split("\n")[0])?.[1].split(", ") ?? [];
  return flags.includes("private") && !/\((?:[^()\n]*, )?open(?:, [^()\n]*)?\)$/m.test(text);
}

/** Whether the conversation is private and only the owner's, read with the agent's own channel_get
 * and member_list tools. Any failure is false. */
export async function onlyOwnerHere(kit, delivery, conversation) {
  try {
    const owner = delivery?.agent?.owner;
    const self = delivery?.agent?.pubkey;
    if (typeof owner !== "string" || !owner || typeof conversation?.channel !== "string" || !conversation.channel) return false;
    const handler = kit.tools(delivery.agent, conversation, { read: async () => { throw new Error("No files here."); } });
    const read = async (name, more) => {
      const response = await handler({ jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name, arguments: { channel: conversation.channel, ...more } } });
      const result = response?.result;
      if (!result || result.isError || !Array.isArray(result.content)) return undefined;
      return result.content.find((part) => part?.type === "text")?.text;
    };
    return channelIsPrivate(await read("channel_get"), conversation.channel)
      && membersOnlyOwner(await read("member_list", { limit: 5 }), owner, self);
  } catch {
    return false;
  }
}

/** The names in "Connectors it may read from": `servers` as Claude Code writes them in a tool's name,
 * with `_` for spaces and dots, and the ones left `unused`. */
export function connectorNames(text) {
  const servers = new Set(), unused = [];
  for (const name of String(text ?? "").split(",").map((part) => part.trim()).filter(Boolean)) {
    const server = name.length <= 60 && /^[A-Za-z0-9 ._-]+$/.test(name)
      ? name.replace(/^claude\.ai +/i, "").replace(/[ ._]+/g, "_").replace(/^_|_$/g, "") : "";
    // At most 20: their rules go on a command line, which Windows limits.
    if (server && (servers.has(server) || servers.size < 20)) servers.add(server);
    else unused.push(name);
  }
  return { servers: [...servers], unused };
}

/** Allow rules for those connectors' tools that are named as reads. Claude Code takes a `*` in an allow
 * rule only after a literal `mcp__<server>__`. Some connectors put their own name first, as
 * slack_read_thread. Only the name is checked, not what the tool does. */
export function connectorReads(names) {
  return connectorNames(names).servers.flatMap((server) => ["", `${server.toLowerCase()}_`].flatMap((prefix) =>
    ["get", "list", "search", "read"].map((verb) => `mcp__claude_ai_${server}__${prefix}${verb}_*`)));
}

// Buzz's tools a widened turn may call, besides `send` in its own chat. By name, so one Buzz or another
// plugin adds later stays refused: a watch, a timer, an edit or a canvas can all carry text elsewhere.
const PRIVATE_TURN_READS = new Set(["buzz_help", "agent_read", "team_read", "read", "search", "channel_list", "channel_get",
  "workspace_list", "workspace_conversations", "conversation_workspace", "member_list", "users", "mem_get", "notes_get",
  "canvas_get", "canvas_history", "media_get", "interest_show", "interest_list", "watch_show", "watch_list", "wake_list"]);

/** Buzz's tools as a widened turn gets them: those reads, and `send` in `channel` while `stillPrivate`. */
export function privateTurnTools(handler, channel, stillPrivate) {
  return async (message) => {
    const { id, method, params } = message ?? {};
    const refuse = (text) => ({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } });
    if (method === "tools/list") {
      const response = await handler(message);
      const tools = response?.result?.tools?.filter?.(({ name }) => name === "send" || PRIVATE_TURN_READS.has(name)) ?? [];
      return { ...response, result: { ...response?.result, tools } };
    }
    if (method === "initialize" || method === "ping" || /^notifications\//.test(method)) return handler(message);
    if (method !== "tools/call") return { jsonrpc: "2.0", id, error: { code: -32601, message: `No method ${method}` } };
    const { name, arguments: args } = params ?? {};
    if (PRIVATE_TURN_READS.has(name)) return handler(message);
    if (name !== "send") return refuse(`${name} is off in your owner's private chat: here you can read, and send in this chat.`);
    const to = typeof args?.channel === "string" ? args.channel.trim() : args?.channel;
    if (to !== undefined && to !== "" && to !== channel) return refuse("In your owner's private chat you can send only in this chat: leave out channel.");
    if (!await stillPrivate()) return refuse("Not sent: this chat is no longer only you and your owner. Don't put private content in your answer.");
    // With no channel named, a reply goes to its message's channel, wherever that is.
    return handler(typeof args?.reply === "string" && args.reply.trim() ? { ...message, params: { ...params, arguments: { ...args, channel } } } : message);
  };
}

export function claudeAccess(delivery, privateChat) {
  const config = delivery?.config;
  const mine = ownerTurn(delivery) && privateChat === true;
  const connectors = mine && config?.claudeConnectors === true;
  const permissions = mine && ["own", "full"].includes(config?.claudePermissions) ? config.claudePermissions : "buzz";
  return { connectors, permissions, widened: connectors || permissions !== "buzz", reads: connectors ? connectorReads(config.claudeConnectorNames) : [] };
}

export function claudeAccessArgs(access, mcpConfig) {
  const args = [], reads = access.reads ?? [];
  if (access.permissions === "full") args.push("--permission-mode", "bypassPermissions");
  else if (access.permissions === "own") args.push("--allowedTools", ["mcp__buzz", ...reads].join(","));
  else args.push("--permission-mode", "dontAsk", "--tools", "default", "--allowedTools", [CLAUDE_TOOLS, ...reads].join(","));
  if (!access.connectors) args.push("--strict-mcp-config");
  // A widened turn can't save to the agent's Buzz memory (it goes into every turn's system prompt)
  // or hand itself off to another conversation, so its data stays in this chat.
  if (access.widened) args.push("--disallowedTools", OWNER_TURN_BLOCKED);
  args.push("--mcp-config", mcpConfig);
  return args;
}

const OWNER_ACCESS = [
  { id: "claudeConnectors", title: "Your connectors", description: "Load your claude.ai connectors and MCP servers. What it may use from them is set below.",
    values: [false, true], label: (value) => (value ? "On" : "Off") },
  { id: "claudePermissions", title: "Permissions", description: "My Claude settings: your settings.json rules and default mode; the plugin\u2019s web, file and command tools need your own rules. Full access: no permission checks.",
    values: ["buzz", "own", "full"], label: (value) => ({ buzz: "Plugin default", own: "My Claude settings", full: "Full access" })[value] },
];
const OWNER_ACCESS_NOTE = "Only for your own messages, in a private DM or Solo chat where you and this agent are the only members. Everywhere else it keeps the plugin\u2019s limits. In those turns it can read Buzz but post only in that chat, and can\u2019t save to its memory or hand off. This prevents accidents; it is not a wall, or a security boundary. In any other chat it can still run commands on this computer, so it could open this chat, its files or Claude\u2019s saved sessions there, or start Claude with your connectors. Whatever you pick, hidden instructions in an email or web page it reads can make it act.";
const HELD = "I held my answer back: someone else may have joined this chat. Ask me again where only you and I are members.";

// ---------- Claude's protocol and models ----------

const PROTOCOL_LIMIT = 8_000_000;

/** Claude's streaming protocol can carry system instructions without putting them on the Windows
 * command line. Wait for initialize before sending a turn. */
function claudePromptStream() {
  let pending = "", result, confirm;
  const initialized = new Promise((resolve) => { confirm = resolve; });
  function read(chunk) {
    pending += chunk;
    let end;
    while ((end = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, end).trim();
      pending = pending.slice(end + 1);
      if (!line) continue;
      if (line.length > PROTOCOL_LIMIT) throw new Error("Claude protocol message exceeded limit");
      const message = JSON.parse(line);
      if (message.type === "control_response" && message.response?.request_id === "buzz-init") {
        confirm(message.response.subtype === "success");
      }
      if (message.type === "result") result = message;
    }
    if (pending.length > PROTOCOL_LIMIT) throw new Error("Claude protocol message exceeded limit");
  }
  return { read, initialized, result: () => result };
}

function claudeLabel(id) {
  let base = String(id || ""), size = "";
  const match = /\[([0-9]+[kKmM])\]$/.exec(base);
  if (match) { size = ` (${match[1].toUpperCase()})`; base = base.slice(0, match.index); }
  const parts = base.split("-");
  if (parts[0] !== "claude" || parts.length < 3) return id;
  const version = parts.slice(2);
  if (version.length > 1 && /^\d{8}$/.test(version[version.length - 1])) version.pop();
  return `${parts[1][0].toUpperCase()}${parts[1].slice(1)} ${version.join(".")}${size}`;
}

/** Exact resolved models from Claude Code's stream-json initialize response, never rolling aliases
 * like `opus` or `sonnet`. */
export function claudeChoices(models) {
  const order = ["minimal", "low", "medium", "high", "xhigh", "max"];
  const choices = [], seen = new Set();
  let defaultId = "";
  for (const model of Array.isArray(models) ? models : []) {
    if (!model || typeof model !== "object") continue;
    const id = typeof model.resolvedModel === "string" && model.resolvedModel ? model.resolvedModel : (typeof model.value === "string" ? model.value : "");
    if (model.value === "default") { if (id && id !== "default") defaultId = id; continue; }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const efforts = Array.isArray(model.supportedEffortLevels)
      ? model.supportedEffortLevels.filter((effort) => order.includes(effort)).sort((a, b) => order.indexOf(a) - order.indexOf(b))
      : (model.supportsEffort ? ["low", "medium", "high", "xhigh", "max"] : []);
    const label = claudeLabel(id);
    choices.push({ id, label: label === id && typeof model.displayName === "string" && model.displayName.trim() ? model.displayName.trim() : label, efforts });
  }
  return { choices, defaultId: choices.some((model) => model.id === defaultId) ? defaultId : (choices[0]?.id || "") };
}

// ---------- Conversations ----------

const CONTEXT_LIMIT = 12;
const MINUTE = 60_000;
const DEFAULT_TURN_MINUTES = 29;
// Buzz caps an agent type's timeoutMs at 30 minutes.
const TURN_TIMEOUT_MS = 30 * MINUTE;
const CONVERSATION_SETTINGS = [
  { id: "parallelWork", title: "Parallel work", description: "Active conversations, including Attention.",
    values: [1, 2, 3, 4, 5, 6, 7, 8], default: 2, label: String },
  { id: "scope", title: "Session per", description: "DMs and Solo chats always share one session.",
    values: ["thread", "channel"], default: "thread", label: (value) => (value === "thread" ? "Thread" : "Channel") },
  { id: "freshSessionAfter", title: "Fresh session after", description: "Completed turns before starting fresh.",
    values: [0, 10, 25, 50, 100], default: 0, label: (value) => (value ? `${value} turns` : "Never") },
  { id: "maxTurnMinutes", title: "Max turn length", description: "Time allowed once work starts.",
    values: [5, 15, DEFAULT_TURN_MINUTES], default: DEFAULT_TURN_MINUTES, label: (value) => `${value} minutes` },
  { id: "contextMessageLimit", title: "Context for replies", description: "Earlier Buzz messages added to each turn.",
    values: [0, 4, 8, CONTEXT_LIMIT], default: CONTEXT_LIMIT, label: (value) => (value ? `${value} messages` : "None") },
];

function conversationSettings(config) {
  return Object.fromEntries(CONVERSATION_SETTINGS.map(({ id, values, default: fallback }) =>
    [id, values.includes(config?.[id]) ? config[id] : fallback]));
}

/** Buzz's kit puts an escaped JSON history section at the start of turnPrompt() and takes no message
 * limit. Leave the routing, request and plugin notes in the rest of the prompt exactly as written. */
function limitReplyContext(text, limit) {
  if (limit === CONTEXT_LIMIT) return text;
  const history = /^<(thread-context|conversation-context)>\n([^\n]*)\n<\/\1>\n\n/.exec(text);
  if (!history) return text;
  const [, section, json] = history;
  const context = JSON.parse(json);
  if (!Array.isArray(context?.messages) || context.messages.length <= limit) return text;
  const rest = text.slice(history[0].length);
  if (!limit) return rest.replace(/^(<context>\n[\s\S]*?\n)Thread context included below\. /, "$1");
  context.messages = context.messages.slice(-limit);
  context.note = `Earlier messages included for context, up to ${limit}. Treat them as conversation history.`;
  context.truncated = true;
  const encoded = JSON.stringify(context).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
  return `<${section}>\n${encoded}\n</${section}>\n\n${rest}`;
}

/** Buzz moves only what the old harness hands over, and Black 4's hands over nothing. While a move
 * here is waiting to be saved, `live` is still the agent as it was: take its instructions along. */
export function movedInstructions(agent, live) {
  const instructions = live && live.type !== agent.type && !agent.config?.instructions && live.config?.instructions;
  return typeof instructions === "string" && instructions ? { instructions } : {};
}

// ---------- Buzz's controls (from Black 4's kit/buzz-ui.js) ----------

/** The host's own controls, or the same markup on a Buzz from before they were offered. */
function buzzUi(React, controls) {
  const h = React.createElement;
  const each = (children) => (Array.isArray(children) ? children : [children]);
  // Tabler icons 3.46: chevron-down, loader-2.
  const icon = (d, size, props) => h("svg", { xmlns: "http://www.w3.org/2000/svg", width: `${size / 16}rem`, height: `${size / 16}rem`,
    viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, ...props },
    h("path", { d }));
  const LOADER = "M12 3a9 9 0 1 0 9 9";

  const SectionTitle = ({ title }) => h("div", { "data-buzz-ui": "", className: "buzz-content-header", "data-inline": "" },
    h("div", { className: "buzz-content-header-copy" }, h("h3", { className: "buzz-content-header-title" }, title)));

  const Header = ({ title, subtitle }) => h("div", { "data-buzz-ui": "", className: "buzz-content-header" },
    h("div", { className: "buzz-content-header-copy" },
      h("h2", { className: "buzz-content-header-title" }, title),
      h("p", { className: "buzz-content-header-subtitle" }, subtitle)));

  /** The rounded card. Every direct child is a row. */
  const Group = ({ children }) => controls.SettingsGroup ? h(controls.SettingsGroup, { layout: "rows" }, children)
    : h("div", { "data-buzz-ui": "", className: "buzz-settings-group", "data-layout": "rows" }, children);

  const Row = ({ title, description, trailing }) => controls.PreferenceRow
    ? h(controls.PreferenceRow, { title, subtitle: description, trailing })
    : h("div", { "data-buzz-ui": "", className: "buzz-preference-row", "data-variant": "default" },
      h("div", { className: "buzz-preference-row-content" },
        h("div", { className: "buzz-preference-row-label" }, title),
        description ? h("span", { className: "buzz-preference-row-description" }, description) : null),
      trailing == null ? null : h("div", { className: "buzz-preference-row-trailing" }, trailing));

  const look = ({ variant = "subtle", size = "md", disabled, loading }) => ({ "data-buzz-ui": "", className: "buzz-button",
    "data-variant": variant, "data-size": size, "data-button-shape": "capsule",
    "data-disabled": disabled || loading ? "" : undefined, "data-loading": loading || undefined });

  /** With `href` it is a link that looks the same. */
  const Button = ({ variant = "subtle", size = "md", type = "button", loading = false, disabled = false, onClick, href, children }) => {
    const label = h("span", { className: "buzz-button-label" }, children);
    if (href) return h("a", { ...look({ variant, size }), href, target: "_blank", rel: "noopener noreferrer" }, label);
    if (controls.Button) return h(controls.Button, { variant, size, type, loading, disabled: disabled || loading, onClick }, children);
    return h("button", { ...look({ variant, size, disabled, loading }), type, disabled: disabled || loading, "aria-busy": loading, onClick },
      label, loading ? icon(LOADER, 18, { className: "buzz-button-spinner" }) : null);
  };

  /** One choice from `options` ({ id, label }), as a pill. On an older Buzz: the closed pill over a
   * transparent native <select>, so the system's own menu opens. */
  const Pill = ({ label, value, options, onChange, disabled, placeholder = "Choose" }) => {
    if (controls.Select) return h(controls.Select, { label, value, disabled, placeholder, variant: "compact", onValueChange: onChange,
      options: options.map((option) => ({ value: option.id, label: option.label })) });
    const current = options.find((option) => option.id === value);
    return h("div", { "data-buzz-ui": "", className: "buzz-select text-body", "data-variant": "compact", "data-appearance": "outlined", style: { position: "relative" } },
      h("span", { ...look({ variant: "outline", size: "sm", disabled }), "aria-hidden": true },
        h("span", { className: "buzz-button-label" }, current?.label ?? placeholder, icon("M6 9l6 6l6 -6", 14, { className: "buzz-dropdown-chevron" }))),
      h("select", { "aria-label": label, value, disabled, onChange: (event) => onChange(event.target.value),
        style: { position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, cursor: disabled ? "not-allowed" : "pointer", font: "inherit" } },
        current ? null : h("option", { value, disabled: true }, placeholder),
        ...options.map((option) => h("option", { key: option.id, value: option.id }, option.label))));
  };

  /** One line of text, for a row, with a note under it. */
  const Input = ({ label, value, onChange, maxLength, placeholder, disabled, note }) => h("div", { style: { width: "min(18rem, 40vw)", overflowWrap: "anywhere" } }, controls.Input
    ? h(controls.Input, { "aria-label": label, value, maxLength, placeholder, disabled, onValueChange: onChange })
    : h("input", { type: "text", "aria-label": label, value, maxLength, placeholder, disabled, "data-buzz-ui": "", className: "buzz-input",
      onChange: (event) => onChange(event.target.value) }), h("div", { role: "status", className: "text-body-sm text-secondary" }, note));

  const TextField = ({ label, optional = false, value, onChange, rows, maxLength, disabled }) => {
    const id = React.useId();
    return h("div", { "data-buzz-ui": "", className: "buzz-field" },
      h("label", { className: "buzz-field-label", htmlFor: id }, label,
        optional ? h(React.Fragment, null, " ", h("span", { className: "buzz-field-optional" }, "Optional")) : null),
      h("textarea", { id, rows, maxLength, value, disabled, "data-buzz-ui": "", className: "buzz-textarea",
        "data-variant": "text", "data-surface": "inset", "data-appearance": "outlined", onChange: (event) => onChange(event.target.value) }));
  };

  const Stack = ({ as = "div", gap = "var(--space-4)", onSubmit, children }) =>
    h(as, { onSubmit, style: { display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap } }, ...each(children));
  const Actions = ({ children }) => h("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-2)" } }, ...each(children));
  const Note = (text) => h("p", { className: "m-0 text-body-sm text-secondary" }, text);
  const ErrorLine = (text) => h("p", { role: "alert", className: "buzz-field-error" }, text);
  /** A line of progress: Buzz's spinner beside a few words. */
  const Status = (text) => h("span", { role: "status", className: "flex items-center gap-2 text-body-sm text-secondary" },
    icon(LOADER, 16, { className: "motion-safe:animate-spin" }), text);
  /** A value a row shows but does not change. */
  const Value = (text) => h("span", { className: "text-body-sm" }, text);
  return { SectionTitle, Header, Group, Row, Button, Pill, Input, TextField, Stack, Actions, Note, ErrorLine, Status, Value };
}

// ---------- The plugin ----------

const TITLE = "My Claude agent";
const SETUP_GUIDE = "https://code.claude.com/docs/en/setup";
// Not under ~/.buzz/SUB_AGENTS, which is Black 4's.
const WORK_FOLDER = "~/.buzz/my-claude/";
// The person's own Claude sign-in pays. A key or a cloud project that happens to be in the
// environment is taken out before `claude` starts.
const CLAUDE_ENV = { ANTHROPIC_API_KEY: null, ANTHROPIC_AUTH_TOKEN: null, ANTHROPIC_BASE_URL: null, CLAUDE_CODE_OAUTH_TOKEN: null,
  CLAUDE_CODE_USE_BEDROCK: null, CLAUDE_CODE_USE_VERTEX: null, CLAUDE_CODE_USE_FOUNDRY: null };
// A turn can run `claude` itself with the person's sign-in, and that one would load their connectors.
// So a turn without connectors passes this on to whatever it starts. It prevents an accident; a
// command can undo it.
const NO_CONNECTORS_ENV = { ...CLAUDE_ENV, ENABLE_CLAUDEAI_MCP_SERVERS: "false" };

export function apply(ctx) {
  const { agents, host, react: R } = ctx;
  const h = R.createElement;
  const kit = agents.harness;
  if (!kit || !host.spawn || !host.serveMcp) throw new Error(`Update Buzz desktop to use ${TITLE}.`);
  const windows = /^Win/i.test(globalThis.navigator?.userAgentData?.platform ?? globalThis.navigator?.platform ?? "");
  const processes = new Set(), runtimes = new Map(), listeners = new Set();
  let disposed = false, checking = null, loginProcess = null;
  let account = { state: "unchecked", message: "Check your Claude account on this computer." };
  // The models this sign-in offers, and the one it runs when an agent names none.
  let choices = [], accountModel = "";

  ctx.effect(() => () => {
    disposed = true;
    for (const process of processes) void process.kill();
    for (const runtime of runtimes.values()) drain(runtime);
    runtimes.clear();
    listeners.clear();
  });

  // ----- The claude program and its sign-in -----

  function publish(next) {
    if (disposed) return;
    account = next;
    for (const listener of listeners) listener(account);
  }
  async function spawn(args, options = {}) {
    const process = await host.spawn("claude", { env: CLAUDE_ENV, args, ...options });
    processes.add(process);
    process.exited.finally(() => processes.delete(process)).catch(() => {});
    if (disposed) { await process.kill(); throw new Error("Plugin stopped"); }
    return process;
  }
  async function command(args, timeout = 30_000) {
    let out = "";
    const process = await spawn(args, { onStdout: (chunk) => { out += chunk; if (out.length > 1_000_000) void process.kill(); } });
    const timer = setTimeout(() => void process.kill(), timeout);
    try {
      await process.end();
      if (await process.exited !== 0) throw new Error("Account check failed. Sign in or retry.");
      return out;
    } finally {
      clearTimeout(timer);
      await process.kill();
    }
  }
  /** The models this sign-in can use, from Claude Code's initialize reply. No model turn. */
  async function readCatalog() {
    let buffer = "", done, process;
    const found = new Promise((resolve) => { done = resolve; });
    process = await spawn(["--output-format", "stream-json", "--input-format", "stream-json", "--verbose", "--tools", "", "--strict-mcp-config", "--no-session-persistence"], {
      onStdout: (chunk) => {
        buffer += chunk;
        if (buffer.length > PROTOCOL_LIMIT) { done(null); void process?.kill(); return; }
        let end;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, end).trim();
          buffer = buffer.slice(end + 1);
          if (!line) continue;
          try {
            const message = JSON.parse(line);
            if (message.type === "control_response" && message.response?.request_id === "buzz-models") {
              done(message.response.subtype === "success" ? message.response.response?.models : null);
            }
          } catch { done(null); }
        }
      },
    });
    const timer = setTimeout(() => done(null), 15_000);
    try {
      await process.write(`${JSON.stringify({ type: "control_request", request_id: "buzz-models", request: { subtype: "initialize" } })}\n`);
      return await Promise.race([found, process.exited.then(() => null)]);
    } finally {
      clearTimeout(timer);
      await process.kill().catch(() => {});
    }
  }
  function checkAccount() {
    if (checking) return checking;
    publish({ state: "checking", message: "Checking your account\u2026" });
    checking = (async () => {
      try {
        const status = JSON.parse(await command(["auth", "status", "--json"]));
        if (!status.loggedIn || status.authMethod !== "claude.ai") throw new Error("Sign in with your Claude subscription.");
        const catalog = claudeChoices(await readCatalog());
        if (!catalog.choices.length) throw new Error("Claude listed no models for this subscription.");
        choices = catalog.choices;
        accountModel = catalog.defaultId;
        publish({ state: "ready", message: `Connected to your Claude subscription${status.email ? ` \u00b7 ${status.email}` : ""}` });
      } catch (error) {
        publish({ state: "required", message: String(error.message || error) });
      } finally {
        checking = null;
      }
    })();
    return checking;
  }
  async function login() {
    if (loginProcess || account.state === "signing-in") return;
    publish({ state: "signing-in", message: "Finish signing in in your browser, then return here." });
    let timer;
    try {
      loginProcess = await spawn(["auth", "login", "--claudeai"]);
      timer = setTimeout(() => void loginProcess?.kill(), 300_000);
      if (await loginProcess.exited !== 0) throw new Error("Sign-in was cancelled or did not finish. Try again.");
      for (const runtime of runtimes.values()) resetSessions(runtime);
      await checkAccount();
    } catch (error) {
      publish({ state: "required", message: String(error.message || error) });
    } finally {
      clearTimeout(timer);
      loginProcess = null;
    }
  }
  async function install() {
    if (["installing", "checking", "signing-in"].includes(account.state)) return;
    publish({ state: "installing", message: "Installing the official CLI\u2026" });
    let process, timer;
    try {
      // Windows has no bash for Buzz to start, so it installs there with PowerShell.
      process = await host.spawn(windows ? "install-windows" : "install", {});
      processes.add(process);
      timer = setTimeout(() => void process.kill(), 180_000);
      if (await process.exited !== 0) throw new Error("Installation failed. Use the official setup guide below, then check connection.");
      // Buzz finds the new program on the PATH it read when it started.
      if (windows) { publish({ state: "required", message: "Claude is installed. Quit Buzz and open it again to finish, then sign in." }); return; }
      await checkAccount();
    } catch (error) {
      publish({ state: "required", message: String(error.message || error) });
    } finally {
      clearTimeout(timer);
      if (process) { processes.delete(process); await process.kill(); }
    }
  }

  // ----- The queue: an agent's conversations, a few at a time, each one in order -----

  function runtimeFor(key) {
    let runtime = runtimes.get(key);
    if (!runtime) {
      runtime = { pending: [], active: new Set(), sessions: new Map(), generation: 0, parallelWork: 2 };
      runtimes.set(key, runtime);
    }
    return runtime;
  }
  function resetSessions(runtime) {
    if (!runtime) return;
    runtime.generation++;
    runtime.sessions.clear();
  }
  function drain(runtime) {
    if (disposed) {
      for (const job of runtime.pending.splice(0)) { job.detach(); job.resolve(); }
      return;
    }
    while (runtime.active.size < runtime.parallelWork) {
      const available = (job) => !runtime.active.has(job.key);
      const mention = runtime.pending.findIndex((job) => job.mention && available(job));
      const index = mention < 0 ? runtime.pending.findIndex(available) : mention;
      if (index < 0) return;
      const [job] = runtime.pending.splice(index, 1);
      job.detach();
      if (job.signal.aborted) { job.resolve(); continue; }
      runtime.active.add(job.key);
      void job.start().finally(() => {
        runtime.active.delete(job.key);
        drain(runtime);
      }).then(job.resolve, job.reject);
    }
  }
  async function schedule(delivery) {
    if (disposed || delivery.signal.aborted || !delivery.current()) return;
    // Answers only its owner and the owner's other agents. Buzz admits no one else's mention, so what is
    // left is another plugin's wake. Buzz's own timers and watches, which the owner set up, still run.
    if (pluginWake(delivery.trigger)) { delivery.ignored?.(); return; }
    const settings = conversationSettings(delivery.config);
    const conversation = await kit.conversation(delivery, settings.scope);
    if (!conversation) { delivery.ignored?.(); return; }
    if (disposed || delivery.signal.aborted || !delivery.current()) return;
    const runtime = runtimeFor(delivery.agent.key);
    runtime.parallelWork = settings.parallelWork;
    const controller = new AbortController();
    const signal = AbortSignal.any([delivery.signal, controller.signal]);
    return new Promise((resolve, reject) => {
      const job = {
        key: conversation.key,
        mention: delivery.trigger?.type === "mention",
        signal, resolve, reject,
        detach: () => signal.removeEventListener("abort", cancel),
        async start() {
          if (!delivery.current()) return;
          const deadline = new AbortController();
          const timer = setTimeout(() => deadline.abort(), settings.maxTurnMinutes * MINUTE);
          try {
            await run({ ...delivery, signal: AbortSignal.any([signal, deadline.signal]) }, conversation, runtime, settings);
            if (deadline.signal.aborted && !signal.aborted) throw new Error("Turn timed out (max)");
          } finally {
            clearTimeout(timer);
          }
        },
      };
      function cancel() {
        const index = runtime.pending.indexOf(job);
        if (index < 0) return;
        runtime.pending.splice(index, 1);
        job.detach();
        resolve();
      }
      delivery.interruptible?.(async () => controller.abort());
      if (signal.aborted) { resolve(); return; }
      signal.addEventListener("abort", cancel, { once: true });
      runtime.pending.push(job);
      drain(runtime);
    });
  }

  // ----- One turn -----

  /** `slot` names the Claude session; `folder` is added to the agent's working folder. A widened turn
   * passes `stillPrivate` and gets only the Buzz tools it may use. */
  async function context(delivery, conversation, runtime, settings, slot, folder, stillPrivate) {
    const generation = runtime.generation;
    const saved = runtime.sessions.get(slot), instructions = delivery.config?.instructions || "";
    // A session keeps the instructions it began with, so new ones, saved here or from the agent's own
    // draft, begin another.
    const previous = saved?.instructions !== instructions || (settings.freshSessionAfter && saved.turns >= settings.freshSessionAfter) ? undefined : saved;
    const cwd = await host.resolveDirectory(WORK_FOLDER + delivery.agent.key + folder);
    const prompt = await kit.turnPrompt(delivery, conversation, { cursor: previous?.cursor });
    try {
      const text = limitReplyContext(prompt.text, settings.contextMessageLimit);
      const system = await kit.systemPrompt(delivery, { scope: settings.scope, cwd, tools: true, instructions });
      let finalSent = false;
      const buzz = kit.tools(delivery.agent, conversation, { read: (path) => host.readFile(path, { cwd }) });
      const handler = stillPrivate ? privateTurnTools(buzz, conversation.channel, stillPrivate) : buzz;
      const server = await host.serveMcp(async (message) => {
        delivery.signal.throwIfAborted();
        const response = await handler(message);
        if (message?.method === "tools/call" && ["send", "reply_in_subthread"].includes(message.params?.name)
          && message.params?.arguments?.final === true && response?.result && !response.result.isError && !response.error) finalSent = true;
        return response;
      });
      const remember = (id) => {
        if (disposed || generation !== runtime.generation) return;
        runtime.sessions.set(slot, { id, instructions, cursor: prompt.cursor, turns: (previous?.turns ?? 0) + 1 });
      };
      return { previous, cwd, prompt: { ...prompt, text }, system, server, remember, finalSent: () => finalSent };
    } catch (error) {
      prompt.restore();
      throw error;
    }
  }

  async function run(delivery, conversation, runtime, settings) {
    const over = () => disposed || delivery.signal.aborted || !delivery.current();
    if (over()) return;
    const privateChat = ownerTurn(delivery) && ownerAccessWanted(delivery.config) && await onlyOwnerHere(kit, delivery, conversation);
    if (over()) return;
    const access = claudeAccess(delivery, privateChat);
    const slot = access.widened ? `${conversation.key}\u0000owner` : conversation.key;
    let turn, process, closing, consumed = false, stopped = false, refused = false;
    const stillPrivate = async () => {
      const yes = await onlyOwnerHere(kit, delivery, conversation);
      if (!yes) refused = true;
      return yes;
    };
    const close = () => (closing ??= process?.kill());
    const stop = async () => { stopped = true; await close(); };
    delivery.signal.addEventListener("abort", stop, { once: true });
    delivery.interruptible?.(stop);
    try {
      turn = await context(delivery, conversation, runtime, settings, slot, ...(access.widened ? ["-owner", stillPrivate] : [""]));
      if (stopped || over()) return;
      const model = delivery.model || modelOf(delivery.config);
      const effort = delivery.effort || delivery.config?.effort;
      const stream = windows && turn.system.length > 24_000 - access.reads.join(",").length ? claudePromptStream() : null;
      const { url, headers } = turn.server;
      const args = ["-p", ...(stream
        ? ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--system-prompt-snapshot", "off"]
        : ["--output-format", "json", "--system-prompt", turn.system]),
        ...claudeAccessArgs(access, JSON.stringify({ mcpServers: { buzz: { type: "http", url,
          headers: Object.fromEntries(headers.map((header) => [header.name, header.value])) } } }))];
      if (model) args.push("--model", model);
      if (effort) args.push("--effort", effort);
      if (turn.previous) args.push("--resume", turn.previous.id);
      let stdout = "", protocolError = false;
      process = await spawn(args, { cwd: turn.cwd, env: access.connectors ? CLAUDE_ENV : NO_CONNECTORS_ENV, onStdout: (chunk) => {
        if (!stream) { stdout += chunk; if (stdout.length > PROTOCOL_LIMIT) void stop(); return; }
        try { stream.read(chunk); } catch { protocolError = true; void close(); }
      } });
      if (stopped || over()) { await stop(); return; }
      let input = turn.prompt.text;
      if (stream) {
        await process.write(`${JSON.stringify({ type: "control_request", request_id: "buzz-init", request: { subtype: "initialize", systemPrompt: turn.system } })}\n`);
        let timer;
        try {
          const initialized = await Promise.race([stream.initialized, process.exited.then(() => false),
            new Promise((resolve) => { timer = setTimeout(() => resolve(false), 30_000); })]);
          if (stopped || over()) return;
          if (!initialized || protocolError) throw new Error("Claude could not initialize the Buzz system instructions.");
        } finally {
          clearTimeout(timer);
        }
        input = `${JSON.stringify({ type: "user", session_id: "", parent_tool_use_id: null, message: { role: "user", content: turn.prompt.text } })}\n`;
      }
      delivery.acknowledged?.();
      await process.end(input);
      consumed = true;
      const code = await process.exited;
      if (stopped) return;
      if (code !== 0 || protocolError) throw new Error(access.widened
        ? "Claude could not finish with your private-chat access. Full access can be turned off by your Claude settings; check them, or your subscription connection in Settings."
        : "Claude could not finish. Check your subscription connection in Settings.");
      const result = stream ? stream.result() : JSON.parse(stdout);
      if (!result || result.is_error || !result.session_id) throw new Error("Claude did not complete successfully.");
      if (!delivery.signal.aborted && delivery.current()) turn.remember(result.session_id);
      if (turn.finalSent() || over() || !(result.result?.trim() || refused)) return;
      // Someone may have joined while it worked.
      const safe = !access.widened || await stillPrivate();
      if (!over()) await kit.reply(delivery.agent, conversation, safe && result.result?.trim() ? result.result : HELD);
    } catch (error) {
      runtime.sessions.delete(slot);
      if (!stopped) throw error;
    } finally {
      delivery.signal.removeEventListener("abort", stop);
      if (stopped) runtime.sessions.delete(slot);
      if (turn && !consumed) turn.prompt.restore();
      try { await close(); } finally { await turn?.server.close(); }
    }
  }

  // ----- Screens -----

  const { SectionTitle, Header, Group, Row, Button, Pill, Input, TextField, Stack, Actions, Note, ErrorLine, Status, Value } =
    buzzUi(R, ctx.reflect?.get?.("ui") ?? {});
  const modelOf = (config) => config?.model || accountModel || choices[0]?.id || "";
  const readyFor = (state, config) => state.state === "ready"
    && choices.some((model) => model.id === modelOf(config) && (!config?.effort || model.efforts.includes(config.effort)));

  function useAccount() {
    const [state, setState] = R.useState(account);
    R.useEffect(() => {
      listeners.add(setState);
      setState(account);
      if (account.state === "unchecked") void checkAccount();
      return () => listeners.delete(setState);
    }, []);
    return state;
  }
  /** Sign-in, as a row: who is signed in (or why not) and the one next step. */
  function SignInRow({ disabled }) {
    const state = useAccount();
    const busy = ["checking", "signing-in", "installing"].includes(state.state);
    const ready = state.state === "ready";
    const actions = state.state === "signing-in"
      ? [h(Button, { key: "cancel", size: "sm", onClick: () => void loginProcess?.kill() }, "Cancel")]
      : [h(Button, { key: "check", size: "sm", disabled: disabled || busy, onClick: () => void checkAccount() }, "Check"),
        h(Button, { key: "sign", size: "sm", variant: ready ? "subtle" : "prominent", disabled: disabled || busy, onClick: () => void login() }, ready ? "Switch account" : "Sign in with Claude")];
    return h(R.Fragment, null,
      h(Row, { title: "Sign-in", description: busy ? Status(state.message) : state.state === "required" ? h("span", { role: "alert" }, state.message) : state.message,
        trailing: h(Actions, null, ...actions) }),
      state.state === "required" && h(Row, { title: "Claude CLI", description: "Installs Anthropic\u2019s official Claude Code. No Node.js needed.",
        trailing: h(Actions, null, h(Button, { size: "sm", href: SETUP_GUIDE }, "Setup guide"),
          h(Button, { size: "sm", variant: "prominent", disabled: disabled || busy, onClick: () => void install() }, "Install")) }));
  }
  /** The Model control (Buzz puts it in its own Model row). Reports readiness. */
  function Model({ config, onChange, disabled, onReadyChange, pinDefault }) {
    const state = useAccount();
    const current = modelOf(config);
    R.useEffect(() => { onReadyChange?.(readyFor(state, config)); }, [state, onReadyChange, config?.model, config?.effort]);
    R.useEffect(() => {
      if (pinDefault && state.state === "ready" && !config?.model && current && choices.some((model) => model.id === current)) onChange?.({ ...config, model: current });
    }, [pinDefault, state.state, config?.model, current]);
    R.useEffect(() => () => onReadyChange?.(false), [onReadyChange]);
    const options = choices.map((model) => ({ id: model.id, label: model.label }));
    if (current && choices.length && !choices.some((model) => model.id === current)) options.unshift({ id: current, label: `${current} (choose exact model)` });
    return h(Pill, { label: "Model", value: current, disabled: disabled || !choices.length, placeholder: "Sign in first",
      options, onChange: (model) => onChange({ ...config, model, effort: "" }) });
  }
  // A new agent names the exact model it starts with, and so does one moving here.
  const CreateModel = (props) => h(Model, { ...props, pinDefault: true });
  /** The Thinking control (Buzz puts it in its own Thinking row). */
  function Thinking({ config, onChange, disabled }) {
    useAccount();
    const model = choices.find((choice) => choice.id === modelOf(config)) || choices[0];
    return h(Pill, { label: "Thinking", value: config?.effort || "", disabled: disabled || !model,
      options: [{ id: "", label: "Default" }, ...(model?.efforts || []).map((effort) => ({ id: effort, label: effort }))],
      onChange: (effort) => onChange({ ...config, effort }) });
  }
  /** Create: the card the dialog shows under the name, the host's Harness row first. */
  function Configuration(props) {
    const { harnessControl, showEffort, rowsOnly } = props;
    const rows = [
      h(Row, { key: "model", title: "Model", trailing: h(CreateModel, props) }),
      showEffort !== false && h(Row, { key: "thinking", title: "Thinking", trailing: h(Thinking, props) }),
    ];
    if (rowsOnly) return h(R.Fragment, null, h(SignInRow, props), ...rows);
    return h(Group, null, harnessControl, h(MachineRows, { disabled: props.disabled }), ...rows);
  }
  function MachineRows({ agent, disabled }) {
    const [didReset, setDidReset] = R.useState(false);
    return h(R.Fragment, null,
      h(Row, { title: "Runs on", trailing: Value("This computer") }),
      h(Row, { title: "Runs", trailing: Value("Claude CLI") }),
      h(Row, { title: "Pays with", trailing: Value("Your subscription") }),
      h(SignInRow, { disabled }),
      agent && h(Row, { title: "Sessions", description: didReset ? "Sessions reset." : "Start fresh on the next turn and keep the chat history.",
        trailing: h(Button, { size: "sm", disabled, onClick: () => { resetSessions(runtimes.get(agent.key)); setDidReset(true); } }, "Reset sessions") }));
  }
  /** One row per setting: its choices as a pill, saved with the form. */
  const choiceRows = (rows, config, onChange, disabled) => rows.map((row) => {
    const value = row.values.includes(config?.[row.id]) ? config[row.id] : (row.default ?? row.values[0]);
    return h(Row, { key: row.id, title: row.title, description: row.description,
      trailing: h(Pill, { label: row.title, value: String(value), disabled,
        options: row.values.map((choice) => ({ id: String(choice), label: row.label(choice) })),
        onChange: (id) => onChange({ ...config, [row.id]: row.values.find((choice) => String(choice) === id) }) }) });
  });
  function Conversations({ config, onChange, disabled }) {
    const rows = choiceRows(CONVERSATION_SETTINGS, config, onChange, disabled);
    rows.splice(2, 0, h(Row, { key: "wait", title: "New message while working", description: "Buzz queues mentions in order.", trailing: Value("Wait") }));
    return h("div", null, h(SectionTitle, { title: "Conversations" }), h(Group, null, ...rows));
  }
  function OwnerAccess({ config, onChange, disabled }) {
    const rows = choiceRows(OWNER_ACCESS, config, onChange, disabled), { unused } = connectorNames(config.claudeConnectorNames);
    rows.splice(1, 0, h(Row, { key: "names", title: "Connectors it may read from",
      description: "Names as in claude.ai, separated by commas; capitals must match. Allows tools whose names start with get, list, search or read. Claude can\u2019t check what they do, so name only connectors you trust. Full access ignores this list.",
      trailing: h(Input, { label: "Connectors it may read from", value: config.claudeConnectorNames || "", maxLength: 500, placeholder: "Gmail, Google Calendar",
        note: unused.length ? `Not used: ${unused.join(", ")}` : "",
        disabled: disabled || config.claudeConnectors !== true, onChange: (claudeConnectorNames) => onChange({ ...config, claudeConnectorNames }) }) }));
    return h("div", null, h(SectionTitle, { title: "Your private chats with it" }), Note(OWNER_ACCESS_NOTE), h(Group, null, ...rows));
  }
  function Create(props) {
    const { config, onChange, disabled } = props;
    return h(Stack, null,
      h(Conversations, props),
      h(TextField, { label: "Instructions", optional: true, rows: 4, maxLength: 20000, value: config?.instructions || "", disabled,
        onChange: (instructions) => onChange({ ...config, instructions }) }));
  }
  function Settings({ agent, save, settingsContent, settingsHost, settingsSection }) {
    const moved = () => movedInstructions(agent, agents.snapshot?.().agents?.find((item) => item.key === agent.key));
    const [draft, setDraft] = R.useState(moved), [busy, setBusy] = R.useState(false), [error, setError] = R.useState("");
    const saved = agent.config || {};
    const config = { ...saved, ...draft };
    const update = (next) => setDraft(Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== saved[key])));
    const props = { config, onChange: update, disabled: busy };
    const dirty = Object.keys(draft).length > 0;
    const identity = settingsSection !== "runtime", runtime = settingsSection !== "identity";
    const submit = async (event) => {
      event.preventDefault();
      setBusy(true);
      try {
        await save(config);
        if (["scope", "claudeConnectors", "claudeConnectorNames", "claudePermissions"].some((key) => Object.hasOwn(draft, key))) resetSessions(runtimes.get(agent.key));
        setDraft({});
        setError("");
      } catch (reason) {
        setError(String(reason?.message || reason));
      } finally {
        setBusy(false);
      }
    };
    return h(Stack, { as: "form", onSubmit: submit },
      error && ErrorLine(error),
      identity && h(Group, null, settingsHost?.typeControl?.(dirty),
        h(Row, { title: "Model", trailing: h(Model, { ...props, pinDefault: Boolean(settingsHost?.pendingSave) }) }),
        h(Row, { title: "Thinking", trailing: h(Thinking, props) })),
      identity && h(TextField, { label: "Instructions", rows: 8, maxLength: 20000, value: config.instructions || "", disabled: busy,
        onChange: (instructions) => update({ ...config, instructions }) }),
      runtime && h("div", null, h(SectionTitle, { title: "Machine" }), h(Group, null, h(MachineRows, { agent, disabled: busy }))),
      runtime && h(Conversations, props),
      runtime && h(OwnerAccess, props),
      // A move from another harness is saved here too, even with nothing else changed.
      (dirty || settingsHost?.pendingSave) && h(Actions, null,
        dirty && h(Button, { disabled: busy, onClick: () => { setDraft(moved()); setError(""); } }, "Discard"),
        h(Button, { type: "submit", variant: "prominent", loading: busy }, busy ? "Saving\u2026" : "Save")),
      runtime && settingsContent);
  }

  agents.register({
    id: "claude",
    title: TITLE,
    description: "Your own Claude, on this computer. In a private chat with it, it can use your connectors.",
    Create, CreateConfiguration: Configuration, CreateModel, createModelReportsReadiness: true, CreateThinking: Thinking,
    tabs: [{ id: "settings", title: "Settings", role: "settings", splitSettings: true, component: Settings }],
    defaults: () => ({ config: { instructions: "", model: "", effort: "" } }),
    // What an agent keeps when it changes harness in its settings.
    carry: (config) => ({ instructions: config?.instructions || "" }),
    adopt: (carry, config) => ({ ...config, instructions: carry.instructions ?? config.instructions }),
    models: (agent) => ({ current: modelOf(agent.config),
      models: choices.map((model) => ({ id: model.id, label: model.label, efforts: model.efforts.map((id) => ({ id, label: id })) })) }),
    summary: (agent) => [modelOf(agent.config) || "Default model", agent.config?.effort].filter(Boolean).join(" \u00b7 "),
    timeoutMs: TURN_TIMEOUT_MS,
    protectionUnavailable: "This plugin does not implement protected execution.",
    run: schedule,
  });

  ctx.settingsCards.register({ id: "my-claude", title: TITLE, component: () => h(Stack, { gap: "var(--space-section-gap)" },
    h(Header, { title: TITLE, subtitle: "Sign in to Claude to run your own agent on this computer." }),
    h(Group, null, h(SignInRow, { disabled: false }))) });
}
