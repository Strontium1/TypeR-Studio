// Only called for the two pinned, SHA-256 verified archives. Keep LZMA off Electron's main thread.
const { workerData } = require("node:worker_threads");
const SevenZip = require("7z-wasm");

(async () => {
  const { directory, archive, names } = workerData;
  const zip = await SevenZip({ print() {} });
  zip.FS.mkdir("/models");
  zip.FS.mount(zip.NODEFS, { root: directory }, "/models");
  zip.FS.chdir("/models");
  if (zip.callMain(["e", "-y", archive, ...names])) throw Error(archive);
})();
