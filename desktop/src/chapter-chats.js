const fs = require("node:fs/promises");
const path = require("node:path");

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
    const { profile, tab, source } = request;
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
    const status = () => directory ? {
      directory,
      root: state.roots?.[chapterKey(directory)] || defaultInstructionsRoot(directory),
    } : null;
    if (action === "status") return status();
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
    } else if (action === "link" || action === "choose") {
      // The main process verified this TXT handle's path during a permission check.
      // Pasted scripts and unresolved handles use the directory picker.
      const chosen = action === "link" && scriptPath && path.extname(scriptPath).toLowerCase() === ".txt"
        ? path.dirname(scriptPath) : await chooseFolder();
      if (!chosen) return status();
      directory = await fs.realpath(chosen);
      if (!(await fs.stat(directory)).isDirectory()) throw new Error("Choose a chapter folder.");
      state.tabs[tabKey] = { directory, source };
    } else {
      throw new Error("Link this tab to a chapter first.");
    }
    await fs.writeFile(stateFile + ".tmp", JSON.stringify(state), { mode: 0o600 });
    await fs.rename(stateFile + ".tmp", stateFile);
    return status();
  }

  // Serialize updates to the shared script bindings and instruction roots.
  return (action, request, scriptPath) => {
    const result = queue.then(() => perform(action, request, scriptPath));
    queue = result.catch(() => {});
    return result;
  };
}

module.exports = { createChapterChats };
