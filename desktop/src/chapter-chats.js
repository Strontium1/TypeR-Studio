const fs = require("node:fs/promises");
const path = require("node:path");
const { chapterThread } = require("./codex-chat");

function defaultInstructionsRoot(directory) {
  for (let parent = directory; ; parent = path.dirname(parent)) {
    if (path.basename(parent).toLowerCase() === "manga") return parent;
    if (path.dirname(parent) === parent) return directory;
  }
}

function createChapterChats(userData, chooseFolder) {
  const stateFile = path.join(userData, "chapter-chats.json");
  let queue = Promise.resolve();

  async function perform(action, request, scriptPath) {
    const { profile, tab, source, expectedThread } = request;
    if (![profile, tab, source].every(value => typeof value === "string" && value.length < 1024) || !tab || !profile) {
      throw new Error("Open a script tab to manage its chapter chat.");
    }
    let state;
    try { state = JSON.parse(await fs.readFile(stateFile, "utf8")); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      state = { tabs: {}, chapters: {} };
    }
    const tabKey = JSON.stringify([profile, tab]);
    const chapterKey = dir => JSON.stringify([profile, process.platform === "win32" ? dir.toLowerCase() : dir]);
    const binding = state.tabs[tabKey];
    let directory = binding?.source === source ? binding.directory : null;
    const current = directory ? state.chapters[chapterKey(directory)] : null;
    const status = () => directory ? {
      directory, threadId: state.chapters[chapterKey(directory)],
      root: state.roots?.[chapterKey(directory)] || defaultInstructionsRoot(directory),
    } : null;
    if (action === "status") return status();
    if ((current || null) !== expectedThread) throw new Error("The chapter chat changed. Reopen its settings.");
    if (action === "root" && directory) {
      const chosen = await chooseFolder("Choose the highest folder containing this chapter's review instructions", status().root);
      if (!chosen) return status();
      const root = await fs.realpath(chosen);
      const relative = path.relative(root, directory);
      if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
        throw new Error("Choose the chapter folder or one of its parent folders.");
      }
      state.roots ||= {};
      state.roots[chapterKey(directory)] = root;
    } else if (["link", "choose", "bind", "bind-folder"].includes(action)) {
      // The main process verified this TXT handle's path during a permission check.
      // Pasted scripts and unresolved handles use the directory picker.
      const chosen = ["link", "bind"].includes(action) && scriptPath && path.extname(scriptPath).toLowerCase() === ".txt"
        ? path.dirname(scriptPath) : await chooseFolder();
      if (!chosen) return status();
      directory = chosen;
    } else if (!["new", "ensure"].includes(action) || !directory) {
      throw new Error("Link this tab to a chapter first.");
    }
    if (action !== "root") {
      directory = await fs.realpath(directory);
      if (!(await fs.stat(directory)).isDirectory()) throw new Error("Choose a chapter folder.");
      const key = chapterKey(directory);
      const previous = state.chapters[key];
      state.tabs[tabKey] = { directory, source };
      if (!["bind", "bind-folder"].includes(action)) state.chapters[key] = await chapterThread(directory, action === "new" ? null : previous);
    }
    await fs.writeFile(stateFile + ".tmp", JSON.stringify(state), { mode: 0o600 });
    await fs.rename(stateFile + ".tmp", stateFile);
    return status();
  }

  // One profile writer. Two tabs linking the same folder share the first thread,
  // and a second reset based on an obsolete thread ID cannot overwrite the first.
  return (action, request, scriptPath) => {
    const result = queue.then(() => perform(action, request, scriptPath));
    queue = result.catch(() => {});
    return result;
  };
}

module.exports = { createChapterChats };
