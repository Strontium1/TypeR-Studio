// Script the six reviews in test-refine-e2e at the HTTP boundary. Pi still handles
// model discovery, tool calls, session resumption and recording accepted edits.
const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

module.exports = async function startLocalProvider(directory, { provider, model }) {
  const reason = "CHAPTER-LAMP. Matches the Japanese.";
  const choices = (lines, format = text => [text]) => ({
    options: ["minimal", "natural", "shorter", "looser"].map((label, i) => ({ label, text: format(lines[i]), reason })),
    recommended: "natural",
  });
  const split = ["Come on, let's go.", "Let's go.", "Go!", "We'd better get going."];
  const replies = [
    choices(["All right.", "Okay.", "Sure.", "Sounds good to me."]),
    choices(["Works for me.", "I'm fine with that.", "Yep.", "If you say so."]),
    { changes: [{ id: "p1:1", text: ["Let's go.", "It's late."], reason }, { id: "p1:2", text: ["Okay."], reason }] },
    choices(split, text => [text, "It's late."]),
    { replacement: '"": Come on!\n"": It is late.', reason },
    choices(split, text => ['"": ' + text + '\n"": It is late.']),
  ];
  let readRules = false;
  const server = http.createServer(async (req, res) => {
    try {
      assert.equal(req.url, "/v1/chat/completions");
      let body = "";
      for await (const chunk of req.setEncoding("utf8")) body += chunk;
      const request = JSON.parse(body);
      assert.equal(request.model, model);
      assert.deepEqual(request.tools.map(tool => tool.function.name), ["read_chapter_source"]);
      const delta = { role: "assistant" };
      if (!readRules) {
        delta.tool_calls = [{ index: 0, id: "call_rules", type: "function",
          function: { name: "read_chapter_source", arguments: '{"source":"rules"}' } }];
        readRules = true;
      } else {
        assert(request.messages.some(m => m.role === "tool" && JSON.stringify(m.content).includes("CHAPTER-LAMP")));
        assert(replies.length, "Unexpected extra review");
        delta.content = JSON.stringify(replies.shift());
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const send = (delta, finish_reason) => res.write("data: " + JSON.stringify({
        id: "chatcmpl-local", object: "chat.completion.chunk", model, choices: [{ index: 0, delta, finish_reason }],
      }) + "\n\n");
      send(delta, null);
      send({}, delta.tool_calls ? "tool_calls" : "stop");
      res.end("data: [DONE]\n\n");
    } catch (error) {
      console.error(error);
      res.writeHead(400).end();
    }
  });
  fs.mkdirSync(directory);
  server.listen(0, "127.0.0.1").unref();
  await once(server, "listening");
  fs.writeFileSync(path.join(directory, "models.json"), JSON.stringify({ providers: { [provider]: {
    api: "openai-completions", baseUrl: "http://127.0.0.1:" + server.address().port + "/v1", apiKey: "local-only",
    models: [{ id: model, reasoning: true, input: ["text", "image"] }],
  } } }));
  return server;
};
