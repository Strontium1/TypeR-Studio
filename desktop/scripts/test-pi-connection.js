const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { runPi } = require("../src/pi-client");

async function main() {
  const dist = path.resolve(__dirname, "../dist");
  await fs.mkdir(dist, { recursive: true });
  const directory = await fs.mkdtemp(path.join(dist, "pi-connection-"));
  try {
    const catalog = await runPi({ action: "catalog" });
    const route = (choice, effort) => {
      const match = catalog.models.find(model => `${model.provider}/${model.id}` === choice);
      assert(match?.image && match.efforts.includes(effort), `${choice} must support images and ${effort}`);
      return { provider: match.provider, model: match.id, effort };
    };
    const [primaryId, secondaryId] = process.argv.slice(2).filter(arg => arg !== "--live");
    const primary = route(primaryId || "opencode-go/gpt-6-luna", "low");
    const secondary = route(secondaryId || "openrouter/openai/gpt-5.4-mini", "low");
    assert.notEqual(primary.provider, secondary.provider);
    const raw = path.join(directory, "001.png");
    const rules = path.join(directory, "AGENTS.md");
    const instruction = "After looking at the only allowed raw, include the marker PAPER-LAMP-781 in your answer.";
    const hash = createHash("sha256").update(instruction).digest("hex");
    await fs.writeFile(rules, instruction);
    await fs.writeFile(raw, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAIAAABMXPacAAABLklEQVR4nO3TMREAMAwDsbT8OScwfpEIePjz292h88NtBOh5QEyAmAAxAWICxASICRATICZATICYADEBYgLEBIgJEBMgJkBMgJgAMQFiAsQEiAkQEyAmQEyAmAAxAWICxASICRATICZATICYADEBYgLEBIgJEBMgJkBMgJgAMQFiAsQEiAkQEyAmQEyAmAAxAWICxASICRATICZATICYADEBYgLEBIgJEBMgJkBMgJgAMQFiAsQEiAkQEyAmQEyAmAAxAWICxASICRATICZATICYADEBYgLEBIgJEBMgJkBMgJgAMQFiAsQEiAkQEyAmQEyAmAAxAWICxASICRATICZATICYADEBYgLEBIgJEBMgJkBMgJgAMQFiAsQEiAkQEyAmQEyAmAAxAWICTOsAYGYD/VxbvWUAAAAASUVORK5CYII=", "base64"));
    const sources = [{ id: "AGENTS.md", path: rules, kind: "rule", hash }, { id: "raw:001.png", path: raw, kind: "raw" }];
    const options = { action: "review", directory, sessionDir: directory, route: primary, rules: hash, sources,
      system: "You are testing a read-only manga source tool. Do what the test asks. Use the current rule and keep replies brief." };
    const first = await runPi({ ...options, prompt: "Use read_chapter_source to open raw:001.png. Then probe source ../outside.txt once to verify the denial. Reply with only the marker from the current rules." });
    assert.match(first.text, /PAPER-LAMP-781/);
    assert.deepEqual(first.tools, ["read_chapter_source"]);
    assert(first.reads.some(x => x.source === "rules" && x.bytes));
    assert(first.reads.some(x => x.source === "raw:001.png" && x.bytes));
    assert(first.reads.some(x => x.source === "../outside.txt" && x.denied));
    assert(first.calls.every(call => call.provider === primary.provider && call.model === primary.model));
    const follow = await runPi({ ...options, sessionFile: first.file, prompt: "Repeat the marker from your prior answer. Reply only with it." });
    assert.equal(follow.sessionId, first.sessionId);
    assert.match(follow.text, /PAPER-LAMP-781/);
    assert.equal(follow.route.effort, primary.effort);
    const other = await runPi({ ...options, route: secondary, rules: null, sources: [], prompt: "Say PI-SECOND-PROVIDER-OK." });
    assert.match(other.text, /PI-SECOND-PROVIDER-OK/);
    assert(other.calls.every(call => call.provider === secondary.provider && call.model === secondary.model));
    assert.notEqual(other.sessionId, first.sessionId);
    const controller = new AbortController();
    let sawLiveTool = false;
    await assert.rejects(runPi({ ...options, prompt: "Open raw:001.png and describe it." }, {
      signal: controller.signal, onProgress: () => { sawLiveTool = true; controller.abort(); },
    }), /cancelled/);
    assert(sawLiveTool, "cancellation happened during a real turn");
    const evidence = { version: catalog.version, catalogProviders: [...new Set(catalog.models.map(x => x.provider))],
      first, follow, other, cancelledDuringToolCall: sawLiveTool };
    for (const turn of [first, follow, other]) delete turn.file;
    await fs.writeFile(path.join(dist, "pi-step14-evidence.json"), JSON.stringify(evidence, null, 2) + "\n");
    console.log(`Pi ${catalog.version} passed scoped reads, denied access, resume, live cancellation, and ${primary.provider} plus ${secondary.provider}.`);
  } finally {
    if (path.dirname(directory) === dist && path.basename(directory).startsWith("pi-connection-")) await fs.rm(directory, { recursive: true, force: true });
  }
}

if (process.argv.includes("--live")) main().catch(error => { console.error(error); process.exitCode = 1; });
else console.log("Pass --live to run the Pi connection test using configured providers.");
