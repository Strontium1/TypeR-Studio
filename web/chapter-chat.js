// Chapter chat settings live in the existing script-tab dialog. The desktop
// process owns the chapter-to-thread mapping shared by all tabs in this profile.
window.TypeRChapterChat = async function (dialog, profile, tab, getSource) {
  const desktop = window.parent.TypeRDesktop;
  if (!desktop?.chapterChat) return;
  const section = document.createElement("section");
  const title = document.createElement("strong");
  title.textContent = "Chapter chat";
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.style.overflowWrap = "anywhere";
  const actions = document.createElement("div");
  section.style.cssText = "border-top:1px solid #777;margin-top:10px;padding-top:10px";
  section.append(title, status, actions);
  dialog.appendChild(section);
  let link, source, piSession;
  function button(label, action, hint) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    if (hint) button.title = hint;
    button.style.cssText = "margin:4px;padding:5px 8px";
    button.onclick = () => run(action);
    actions.appendChild(button);
  }
  function render(error) {
    if (!dialog.isConnected) return;
    section.dataset.threadId = piSession?.id || "";
    const chat = piSession?.id;
    status.textContent = error || (link
      ? link.directory + " · Rules: " + (link.root || link.directory) + " · " +
        (chat ? "Pi chat " + chat.slice(-8) : "Fresh Pi chat")
      : "Link this script tab to its chapter to keep a review conversation.");
    actions.replaceChildren();
    if (link) {
      button("Start new chat", "new", "Start a fresh Pi chat for all tabs linked to this chapter.");
      button("Change chapter folder…", "choose");
      button("Choose instructions root…", "root", "Choose the upper folder whose AGENTS.md rules apply to this chapter.");
    } else {
      button(source?.handle ? "Link chapter chat" : "Choose chapter folder…", "link");
    }
  }
  async function run(action) {
    actions.replaceChildren();
    status.textContent = action === "new" ? "Starting a fresh chapter chat…" : "Loading chapter chat…";
    try {
      const scriptPath = action === "link" && source?.handle && window.parent.TypeRApp?.whereIs
        ? await window.parent.TypeRApp.whereIs(source.handle, true).catch(() => null) : null;
      const request = { profile, tab: String(tab), source: source?.linkId || source?.handle?.name || "" };
      if (action === "new") await desktop.refine("pi-new", request);
      else link = await desktop.chapterChat(action, request, scriptPath);
      piSession = link && await desktop.refine("pi-status", request);
      render();
    } catch (error) { render(error.message); }
  }
  try {
    source = await getSource();
    if (dialog.isConnected) await run("status");
  } catch (error) { status.textContent = error.message; }
};
