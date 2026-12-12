// The only processes used here are disposable child processes launched by the test.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const path = require("node:path");
const guard = require("../src/local-engine-guard");

test("recovery requires matching path and creation time, even with the same process name", async (t) => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { windowsHide: true, stdio: "ignore" });
  t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill(); });
  await once(child, "spawn");
  const record = await guard.watch(child, process.execPath, (error) => assert.fail(error));
  assert.equal(record.pid, child.pid);
  assert.ok(record.created);
  assert.equal(await guard.recover(child.pid, process.execPath), "unverified");
  assert.equal(await guard.recover({ ...record, owner: 0 }, process.execPath), "unverified");
  const past = spawn(process.execPath, ["-e", ""], { windowsHide: true, stdio: "ignore" });
  await once(past, "exit");
  assert.equal(await guard.recover({ ...record, owner: past.pid, created: record.created + "1" }, process.execPath), "unverified");
  const other = path.join(path.dirname(process.execPath), "other", path.basename(process.execPath));
  assert.equal(await guard.recover({ ...record, owner: past.pid, exe: other }, other), "unverified");
  assert.equal(await guard.recover(record, process.execPath), "owned");
  assert.equal(child.exitCode, null);
  assert.equal(child.signalCode, null);
  const exited = once(child, "exit");
  child.kill();
  await exited;
  assert.equal(await guard.recover(record, process.execPath), "gone");
});

test("watchdog refuses an unexpected executable and recovery only stops the verified orphan", async (t) => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { windowsHide: true, stdio: "ignore" });
  t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill(); });
  await once(child, "spawn");
  await assert.rejects(guard.watch(child, path.join(path.dirname(process.execPath), "another.exe"), assert.fail), /watchdog|process/i);
  assert.equal(child.exitCode, null);
  const record = await guard.watch(child, process.execPath, assert.fail);
  const owner = spawn(process.execPath, ["-e", ""], { windowsHide: true, stdio: "ignore" });
  await once(owner, "exit");
  const gone = once(child, "exit");
  assert.equal(await guard.recover({ ...record, owner: owner.pid }, process.execPath), "gone");
  await gone;
});
