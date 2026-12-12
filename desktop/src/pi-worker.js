const fs = require("node:fs/promises");
const path = require("node:path");
const { findPackageJSON } = require("node:module");
const { createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { createInterface } = require("node:readline");

const send = message => process.stdout.write(JSON.stringify(message) + "\n");
const digest = value => createHash("sha256").update(value).digest("hex");
const type = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
const supportsFastMode = model => model.provider === "openai" && ["openai-responses", "openai-codex-responses"].includes(model.api);

function explainError(message) {
  if (!message) return "";
  if (/context.{0,20}(?:length|window|limit)|too many tokens/i.test(message)) return "chapter exceeds the model context window";
  const code = message.match(/\b[45]\d\d\b/)?.[0];
  if (code) return `HTTP ${code}`;
  if (/image|base64/i.test(message)) return "image input error";
  if (/credential|auth|api key/i.test(message)) return "authentication error";
  if (/fetch|network|socket|connect/i.test(message)) return "connection error";
  if (/unsupported|not supported|not available/i.test(message)) return "model unavailable";
  if (/tool|schema/i.test(message)) return "tool input error";
  return "";
}

async function readAllowed(item) {
  if (!item || await fs.realpath(item.path) !== item.path) throw new Error("This source is outside the allowed sources for the review.");
  const maxBytes = ["raw", "script"].includes(item.kind) ? 8 * 1024 * 1024 : 192 * 1024;
  const file = await fs.open(item.path, "r");
  try {
    const info = await file.stat();
    if (item.mtimeMs !== undefined && (info.mtimeMs !== item.mtimeMs || info.size !== item.size)) throw new Error("Chapter source changed. Run Refine again.");
    if (!info.isFile() || info.size > maxBytes) throw new Error("This source is too large for a scoped read.");
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    const data = bytes.subarray(0, bytesRead);
    if (bytesRead !== info.size || (item.hash && digest(data) !== item.hash)) throw new Error("This source changed during the review.");
    if (item.kind !== "raw") return { type: "text", text: `${item.id}\n${data.toString("utf8")}` };
    const mimeType = type[path.extname(item.path).toLowerCase()];
    if (!mimeType) throw new Error("This raw image type is unsupported.");
    return { type: "image", mimeType, data: data.toString("base64") };
  } finally { await file.close(); }
}

async function run(request, controller) {
  const { install } = request;
  const sdk = await import(pathToFileURL(install.sdk));
  // Check the review API while loading the model picker, before any provider turn.
  const required = [sdk.SessionManager?.open];
  if (request.action !== "record") {
    required.push(sdk.ModelRuntime?.create, sdk.SessionManager?.create, sdk.SettingsManager?.inMemory,
      sdk.createExtensionRuntime, sdk.createAgentSession);
  }
  if (required.some(fn => typeof fn !== "function")) {
    throw new Error(`Pi ${install.version} is missing SDK features Refine needs. Check for Pi and TypeR updates.`);
  }
  if (request.action === "record") {
    const history = sdk.SessionManager.open(request.sessionFile, request.sessionDir, request.directory);
    if (!history.getEntries().some(entry => entry.type === "custom" && entry.customType === "typer-accepted" && entry.data?.id === request.record.id)) {
      history.appendCustomEntry("typer-accepted", request.record);
    }
    return { recorded: true };
  }
  async function importDependency(name, entry) {
    const manifest = findPackageJSON(name, pathToFileURL(install.sdk));
    const pkg = JSON.parse(await fs.readFile(manifest, "utf8"));
    const exported = pkg.exports[entry];
    return import(pathToFileURL(path.join(path.dirname(manifest), exported.import?.default || exported.import || exported.default || exported)));
  }
  const { getSupportedThinkingLevels } = await importDependency("@earendil-works/pi-ai", "./compat");
  const { Type } = await importDependency("typebox", ".");
  const runtime = await sdk.ModelRuntime.create({
    authPath: path.join(install.config, "auth.json"), modelsPath: path.join(install.config, "models.json"),
    modelsStorePath: path.join(install.config, "models-store.json"), signal: controller.signal,
  });
  try {
    const describe = model => ({ provider: model.provider, id: model.id, name: model.name,
      efforts: getSupportedThinkingLevels(model), image: model.input.includes("image"), supportsFastMode: supportsFastMode(model) });
    if (request.action === "catalog") {
      const available = await runtime.getAvailable(undefined, { signal: controller.signal });
      return { version: install.version, models: available.filter(model => runtime.getPhysicalModel(model.provider, model.id)).map(describe) };
    }
    const { provider, model: modelId, effort, fastMode = false } = request.route;
    const model = runtime.getPhysicalModel(provider, modelId);
    if (!model || !runtime.hasConfiguredAuth(provider)) throw new Error("The selected Pi model or provider is unavailable. Check your Pi configuration and choose a model again.");
    if (fastMode && !supportsFastMode(model)) throw new Error("The selected Pi model cannot request OpenAI Fast mode.");
    const efforts = getSupportedThinkingLevels(model);
    if (!efforts.includes(effort)) throw new Error("The selected reasoning effort is unavailable for this Pi model.");
    const sessionManager = request.sessionFile ? sdk.SessionManager.open(request.sessionFile, request.sessionDir, request.directory) :
      sdk.SessionManager.create(request.directory, request.sessionDir);
    const reads = [];
    const rules = request.sources.filter(item => item.kind === "rule");
    const branch = sessionManager.getBranch();
    const lastRules = branch.findLast(entry => entry.type === "custom" && entry.customType === "typer-rules");
    const needsRules = (rules.length > 0 || Boolean(lastRules)) && lastRules?.data?.revision !== request.rules;
    if (needsRules) {
      const superseded = new Set(branch.filter(entry => entry.type === "context_edit").map(entry => entry.targetId));
      for (const entry of branch) {
        if (entry.type === "message" && entry.message.role === "toolResult" && entry.message.details?.typerSource === "rules" && !superseded.has(entry.id)) {
          sessionManager.appendContextEdit(entry.id, { content: "These rules were superseded. Use the current chapter rules." });
        }
      }
    }
    const allow = new Map(request.sources.filter(item => item.kind !== "rule").map(item => [item.id, item]));
    let rulesRead = !needsRules;
    const reader = {
      name: "read_chapter_source", label: "Read chapter source", description: "Use list to see the chapter files, rules for applicable instructions, or an exact file ID to read the file. For a script, optionally search for a literal phrase to see matching lines with context.",
      parameters: Type.Object({ source: Type.String(), query: Type.Optional(Type.String()) }),
      async execute(_id, { source, query }) {
        if (source === "list") {
          return { content: [{ type: "text", text: [...allow.keys()].join("\n") }], details: { typerSource: source } };
        }
        const items = source === "rules" ? rules : [allow.get(source)];
        try {
          if (items.some(item => item?.kind === "raw") && !model.input.includes("image")) throw new Error("The selected model cannot read images.");
          const content = await Promise.all(items.map(readAllowed));
          if (query !== undefined) {
            if (!query.trim() || items.length !== 1 || items[0].kind !== "script") throw new Error("Use a nonempty search query with a chapter script.");
            const lines = content[0].text.split(/\r?\n/).slice(1);
            const matches = [];
            const needle = query.toLowerCase();
            for (let i = 0; i < lines.length && matches.length < 30; i++) {
              if (lines[i].toLowerCase().includes(needle)) {
                const start = Math.max(0, i - 2);
                matches.push(lines.slice(start, i + 3).map((line, n) => (start + n + 1) + " " + line).join("\n"));
              }
            }
            content[0].text = matches.join("\n---\n") || "No matching lines.";
          }
          if (source === "rules") rulesRead = true;
          reads.push({ source, bytes: content.reduce((size, item) => size + (item.type === "text" ? Buffer.byteLength(item.text) : Buffer.from(item.data, "base64").length), 0) });
          return { content: content.length ? content : [{ type: "text", text: "No current AGENTS.md files." }], details: { typerSource: source } };
        } catch (error) {
          reads.push({ source, denied: true });
          throw new Error(error.code ? "This chapter source is unavailable." : error.message);
        }
      },
    };
    const resources = {
      getExtensions: () => ({ extensions: [], errors: [], runtime: sdk.createExtensionRuntime() }),
      getSkills: () => ({ skills: [], diagnostics: [] }), getPrompts: () => ({ prompts: [], diagnostics: [] }),
      getThemes: () => ({ themes: [], diagnostics: [] }), getAgentsFiles: () => ({ agentsFiles: [] }),
      getSystemPrompt: () => request.system, getSystemPromptSource: () => undefined,
      getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [], extendResources: () => {}, reload: async () => {},
    };
    const settings = sdk.SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
    settings.setCacheWarmingMode("off");
    const { session } = await sdk.createAgentSession({ cwd: request.directory, agentDir: request.sessionDir,
      modelRuntime: runtime, model, thinkingLevel: effort, sessionManager, resourceLoader: resources,
      settingsManager: settings, tools: [reader.name], customTools: [reader] });
    let requestedTier, serviceTier;
    if (supportsFastMode(model)) {
      const { onPayload, onProviderStreamEvent } = session.agent;
      session.agent.onPayload = async (payload, selected) => {
        const request = await onPayload?.(payload, selected) ?? payload;
        serviceTier = undefined;
        // Pi's simple stream drops provider-specific options before building the body.
        requestedTier = fastMode ? "priority" : "default";
        return { ...request, service_tier: requestedTier };
      };
      session.agent.onProviderStreamEvent = async (event, selected) => {
        if (["response.completed", "response.done"].includes(event?.type)) serviceTier = event.response?.service_tier;
        await onProviderStreamEvent?.(event, selected);
      };
    }
    const abort = () => { session.abort().catch(() => {}); };
    controller.signal.addEventListener("abort", abort, { once: true });
    const calls = [];
    const off = session.subscribe(event => {
      if (event.type === "message_end" && event.message.role === "assistant") {
        const { provider, model, stopReason, usage, errorMessage } = event.message;
        calls.push({ provider, model, stopReason, usage, requestedTier, serviceTier });
        if (errorMessage) calls.at(-1).error = fastMode && /service[ _-]?tier|priority|fast mode/i.test(errorMessage)
          ? "Fast mode was rejected. Turn it off or choose another OpenAI model" : explainError(errorMessage);
      }
      if (event.type === "tool_execution_start") send({ progress: "Reading chapter sources…" });
    });
    try {
      controller.signal.throwIfAborted();
      if (session.getActiveToolNames().join() !== reader.name) throw new Error("Pi could not activate the scoped chapter reader.");
      const prompt = needsRules ? `First call read_chapter_source with {"source":"rules"} to read current AGENTS.md files.\n${request.prompt}` : request.prompt;
      const started = performance.now();
      await session.prompt(prompt);
      controller.signal.throwIfAborted();
      const last = calls.at(-1);
      if (!last || !["stop", "length"].includes(last.stopReason)) throw new Error(`Pi provider ${provider} could not complete the review${last?.error ? ` (${last.error})` : ""}.`);
      if (last.stopReason === "length") throw new Error("The Pi response was cut short. Review a smaller selection or choose another model.");
      if (!rulesRead) throw new Error(reads.some(item => item.source === "rules" && item.denied)
        ? "Pi could not read the current chapter rules. Check that they are accessible, then run the review again."
        : "Pi did not read the current chapter rules. Run the review again.");
      if (needsRules) sessionManager.appendCustomEntry("typer-rules", { revision: request.rules });
      const text = session.getLastAssistantText();
      if (!text) throw new Error("Pi returned an empty review.");
      return { text, file: sessionManager.getSessionFile(), sessionId: sessionManager.getSessionId(),
        route: { ...describe(model), effort: session.thinkingLevel, fastMode, serviceTier: last.serviceTier }, calls, reads,
        requestBytes: Buffer.byteLength(prompt), latencyMs: Math.round(performance.now() - started), tools: session.getActiveToolNames() };
    } finally {
      off();
      controller.signal.removeEventListener("abort", abort);
      session.dispose();
    }
  } finally { await runtime.settleCredentialWrites(); }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const controller = new AbortController();
let running = false;
input.on("line", async line => {
  if (running) { controller.abort(); return; }
  running = true;
  try { send({ result: await run(JSON.parse(line), controller) }); }
  catch (error) {
    const message = error instanceof Error && /^(?:Pi |The Pi |The selected )/.test(error.message) ? error.message : "Could not initialize Pi's SDK or chapter session.";
    send({ error: message });
  } finally { input.close(); process.stdin.unref(); }
});
