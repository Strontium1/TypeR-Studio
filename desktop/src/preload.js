// All the page can ask of the app. There's no file access here on purpose: the page goes through
// the same pickers and handles as in a browser, so a download from the site can do no more here.
// The exceptions: reading, never writing, the Photoshop plugin's settings files, at fixed places,
// installing a font in the user's own font folder and reading new or changed files from the
// computer's font folders, and
// opening in Photoshop the PSD files the page already holds, in the Photoshop found or the one the
// user picked in the system's own dialog.

const { contextBridge, ipcRenderer, webFrame } = require("electron");

webFrame.setVisualZoomLevelLimits(1, 1);

contextBridge.exposeInMainWorld("TypeRDesktop", {
  platform: { darwin: "mac", win32: "windows" }[process.platform] || "linux",
  alive: () => ipcRenderer.send("page-alive"),
  ready: () => ipcRenderer.send("page-ready"),
  setMenu: (model) => ipcRenderer.send("set-menu", model),
  // The menu bar takes submenus (main.js)
  menuSubmenus: true,
  setStrings: (strings) => ipcRenderer.send("set-strings", strings),
  chapterChat: (action, request, scriptPath) => ipcRenderer.invoke("chapter-chat", action, request, scriptPath),
  refine: (action, request) => ipcRenderer.invoke("chapter-refine", action, request),
  onRefineProgress: (listener) => {
    const receive = (_event, progress) => listener(progress);
    ipcRenderer.on("refine-progress", receive);
    return () => ipcRenderer.removeListener("refine-progress", receive);
  },
  // The theme's colors for the window's own buttons on Windows and Linux (web/theme.js)
  setTitleBar: (color, symbolColor) => ipcRenderer.send("set-title-bar", color, symbolColor),
  onMenuAction: (listener) => ipcRenderer.on("menu-action", (event, id) => listener(id)),
  onMenuKey: (listener) => ipcRenderer.on("menu-key", (event, command) => listener(command)),
  textEdit: (command) => ipcRenderer.send("text-edit", command),
  onUpdateReady: (listener) => ipcRenderer.on("update-ready", () => listener()),
  // How far a new version of the app has downloaded, 0 to 100, until update-ready
  onUpdateProgress: (listener) => ipcRenderer.on("update-progress", (event, percent) => listener(percent)),
  // A script sent by TypeR for Photoshop with the pages it opens here: { name, text }
  onImportScript: (listener) => ipcRenderer.on("import-script", (event, script) => listener(script)),
  reloadForUpdate: () => ipcRenderer.send("reload-for-update"),
  // False when run from its sources or in a test: the page doesn't ask GitHub for the latest
  // version then. Apps before 0.1.7 don't say, and are all installed ones.
  releaseCheck: !process.argv.includes("--typer-release-check=off"),
  // Help > Check for Updates…: "ready" (update-ready follows), "none" or "failed". `downloading`
  // is told when a new version of the app itself starts downloading, which takes a while.
  checkForUpdates: async (downloading) => {
    const tell = () => { if (typeof downloading === "function") downloading(); };
    ipcRenderer.on("update-downloading", tell);
    try {
      return await ipcRenderer.invoke("check-for-updates");
    } finally {
      ipcRenderer.removeListener("update-downloading", tell);
    }
  },
  // Settings > Automatic updates: whether the app looks for new versions on its own
  autoUpdates: {
    get: () => ipcRenderer.invoke("auto-updates"),
    set: (on) => ipcRenderer.invoke("set-auto-updates", on === true),
  },
  // The Photoshop plugin's storage files on this computer, read only, or null
  findPhotoshopSettings: () => ipcRenderer.invoke("photoshop-settings"),
  // Installs the Font FindeR's fonts for this user, as the Photoshop plugin does: font files
  // only, written in the user's own font folder
  fixedFontInstall: true,
  installFonts: (fonts) => ipcRenderer.invoke("install-fonts", fonts),
  windowsFontFiles: () => ipcRenderer.invoke("windows-font-files"),
  readWindowsFont: (id, revision) => ipcRenderer.invoke("windows-font-file", id, revision),
  // Fonts installed while the app is open, which the page can't see until the app starts again:
  // the font files added to the computer's font folders since it started ({ file, key }), the
  // bytes of one of them, read only, and a word when a font folder changes
  newFonts: () => ipcRenderer.invoke("new-fonts"),
  readFont: (file) => ipcRenderer.invoke("read-font", file),
  onFontsChanged: (listener) => ipcRenderer.on("fonts-changed", () => listener()),
  // A question as the window closes (web/feedback.js): said when there is one, then answered
  setFarewell: (on) => ipcRenderer.send("set-farewell", on),
  onFarewell: (listener) => ipcRenderer.on("farewell", () => listener()),
  farewellShown: () => ipcRenderer.send("farewell-shown"),
  closeNow: () => ipcRenderer.send("farewell-done"),
  // The Photoshops installed, and opening pages in one. Photoshop needs a file's path, which a
  // handle doesn't give: the page asks about the handle's permission between whereStart and
  // whereEnd, and the app answers with the path it was asked about. Only those paths open.
  photoshop: {
    list: () => ipcRenderer.invoke("photoshop-list"),
    // With a script, TypeR in Photoshop takes it into a tab as the pages open. A page Photoshop
    // already has open opens again as it is now; one with changes not saved there comes back as
    // { ok: false, unsaved: [names] }, and opens over them only with replace.
    open: (id, paths, script, replace) => ipcRenderer.invoke("photoshop-open", id, paths, script || null, replace === true),
    sendsScript: true,
    whereStart: (name, directory, exactFile) => ipcRenderer.invoke("where-start", name, directory, exactFile === true),
    whereEnd: (token) => ipcRenderer.invoke("where-end", token),
    // Locate Photoshop…: the system's dialog, where the user picks the Photoshop to use, kept by
    // the app; forget lets it go. The page gives no path. Not on Linux, which has no Photoshop.
    ...(process.platform === "darwin" || process.platform === "win32" ? {
      locate: () => ipcRenderer.invoke("photoshop-locate"),
      forget: () => ipcRenderer.invoke("photoshop-forget"),
    } : {}),
  },
  // The image an action's Place step names, by its path: its bytes, or null when it isn't an
  // image or can't be read. Read only.
  readImage: (file) => ipcRenderer.invoke("read-image", file),
  // Help > Show Log File: the app's log, shown in the Finder or the Explorer
  showLog: () => ipcRenderer.invoke("show-log"),
  // The app's crashes since the last time, given once: [{ at, crash }] (stats.js counts them)
  takeCrashes: () => ipcRenderer.invoke("take-crashes"),
  // What Discord friends see while TypeR Studio is open (Settings > Discord activity): the
  // page says which page it is on, or null for nothing
  discord: {
    available: () => ipcRenderer.invoke("discord-available"),
    set: (activity) => ipcRenderer.send("discord-activity", activity),
  },
  // Firefly's account lives in a separate session owned by the main process.
  firefly: {
    status: () => ipcRenderer.invoke("firefly-status"),
    credits: () => ipcRenderer.invoke("firefly-credits"),
    connect: () => ipcRenderer.invoke("firefly-connect"),
    disconnect: () => ipcRenderer.invoke("firefly-disconnect"),
    generate: (id, request) => ipcRenderer.invoke("firefly-generate", id, request),
    cancel: (id) => ipcRenderer.send("firefly-cancel", id),
    onState: (listener) => {
      const receive = (_event, state) => listener(state);
      ipcRenderer.on("firefly-state", receive);
      return () => ipcRenderer.removeListener("firefly-state", receive);
    },
  },
  // The Gemini app's account (Google AI Pro or Ultra), also in its own session in the main process
  gemini: {
    status: () => ipcRenderer.invoke("gemini-status"),
    connect: () => ipcRenderer.invoke("gemini-connect"),
    usage: () => ipcRenderer.invoke("gemini-usage"),
    disconnect: () => ipcRenderer.invoke("gemini-disconnect"),
    generate: (id, request) => ipcRenderer.invoke("gemini-generate", id, request),
    cancel: (id) => ipcRenderer.send("gemini-cancel", id),
    onState: (listener) => {
      const receive = (_event, state) => listener(state);
      ipcRenderer.on("gemini-state", receive);
      return () => ipcRenderer.removeListener("gemini-state", receive);
    },
  },
  upscale: {
    status: () => ipcRenderer.invoke("upscale", "status"),
    choose: () => ipcRenderer.invoke("upscale", "choose"),
    install: () => ipcRenderer.invoke("upscale", "install"),
    remove: () => ipcRenderer.invoke("upscale", "remove"),
    read: (key) => ipcRenderer.invoke("upscale", "read", key),
    installTorch: gpu => ipcRenderer.invoke("upscale", "torch-install", gpu),
    removeTorch: gpu => ipcRenderer.invoke("upscale", "torch-remove", gpu),
    loadTorch: (key, gpu) => ipcRenderer.invoke("upscale", gpu ? "torch-gpu-load" : "torch-load", key),
    addModels: () => ipcRenderer.invoke("upscale", "model-add"),
    removeModel: key => ipcRenderer.invoke("upscale", "model-remove", key),
    readModel: key => ipcRenderer.invoke("upscale", "model-read", key),
    installRuntime: () => ipcRenderer.invoke("upscale", "runtime"),
    installTrt: () => ipcRenderer.invoke("upscale", "trt-install"),
    removeTrt: () => ipcRenderer.invoke("upscale", "trt-remove"),
    loadTrt: key => ipcRenderer.invoke("upscale", "trt-load", key),
    installCuda: () => ipcRenderer.invoke("upscale", "cuda-install"),
    removeCuda: () => ipcRenderer.invoke("upscale", "cuda-remove"),
    loadCuda: key => ipcRenderer.invoke("upscale", "cuda-load", key),
    cudaTile: tile => ipcRenderer.invoke("upscale", "cuda-tile", tile),
    stopCuda: () => ipcRenderer.send("upscale-stop"),
    cancel: () => ipcRenderer.send("upscale-cancel"),
    onProgress: (listen) => {
      const receive = (_, data) => listen(data);
      ipcRenderer.on("upscale-progress", receive);
      return () => ipcRenderer.removeListener("upscale-progress", receive);
    },
  },
  // Generative Fill with FLUX on this computer: nothing is downloaded until a model is installed
  localAI: {
    status: () => ipcRenderer.invoke("local-ai-status"),
    load: (id, model) => ipcRenderer.invoke("local-ai-load", id, model),
    unload: (id, model) => ipcRenderer.invoke("local-ai-unload", id, model),
    onState: (listen) => {
      const receive = (_, state) => listen(state);
      ipcRenderer.on("local-ai-state", receive);
      return () => ipcRenderer.removeListener("local-ai-state", receive);
    },
    install: (id, model) => ipcRenderer.invoke("local-ai-install", id, model),
    remove: (model) => ipcRenderer.invoke("local-ai-remove", model),
    generate: (id, request) => ipcRenderer.invoke("local-ai-generate", id, request),
    cancel: (id) => ipcRenderer.send("local-ai-cancel", id),
    onProgress: (listener) => ipcRenderer.on("local-ai-progress", (event, progress) => listener(progress)),
  },
});
