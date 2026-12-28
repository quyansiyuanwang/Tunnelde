import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(new URL("./idle-peer.py", import.meta.url));
const run = promisify(execFile);

async function until(check, label, timeout = 15000) {
  const end = Date.now() + timeout;
  do {
    if (await check()) return;
    await pause(200);
  } while (Date.now() < end);
  assert.fail(label);
}

export function startIdlePeer() {
  assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(process.platform, "win32");
  const env = { ...process.env };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  const peer = spawn("python", ["-u", helper], {
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const rows = createInterface({ input: peer.stdout });
  let fixture;
  const events = [];
  rows.on("line", (row) => {
    const info = JSON.parse(row);
    if (!fixture) {
      fixture = info;
      return;
    }
    assert(!("password" in info));
    events.push(info);
    console.log("loopback", info.name, info.t);
  });

  async function check(desktop, baseline) {
    await until(() => fixture, "Loopback server did not start");
    const { version, page, report } = desktop;
    assert.equal(version, baseline ? "2.15.0-beta.3" : "2.15.0-beta.5");
    const result = { version, events: [] };
    (report.idleSessions ??= []).push(result);
    const cursor = events.length;
    const count = (kind) => events.slice(cursor).filter((event) => event.name === kind).length;
    if (baseline) {
      const host = await desktop.invoke("host_create", {
        input: {
          name: "Loopback QA",
          host: "127.0.0.1",
          port: fixture.port,
          username: "fixture",
          authMethod: "password",
          tags: [],
        },
      });
      fixture.hostId = host.id;
    }
    const hostId = fixture.hostId;
    assert(hostId);
    const key = await desktop.invoke("ssh_probe", { hostId });
    assert.equal(key.fingerprint, fixture.fingerprint);
    if (baseline) await desktop.invoke("ssh_trust", { hostId, fingerprint: key.fingerprint });
    assert.deepEqual(await desktop.invoke("ssh_sessions"), []);
    const { id: sessionId } = await desktop.invoke("ssh_connect", {
      request: { hostId, password: fixture.password, cols: 100, rows: 30 },
    });
    assert(sessionId);
    const current = async () => {
      const live = await desktop.invoke("ssh_sessions");
      return live.length === 1 && live[0].id === sessionId;
    };
    try {
      await page.evaluate(async (id) => {
        const tauri = globalThis.__TAURI_INTERNALS__;
        globalThis.__qaEcho = "";
        await tauri.invoke("plugin:event|listen", {
          event: "ssh://data",
          target: { kind: "Any" },
          handler: tauri.transformCallback(({ payload }) => {
            if (payload.sessionId === id) globalThis.__qaEcho += globalThis.atob(payload.data);
          }),
        });
      }, sessionId);
      await desktop.invoke("ssh_attach", { sessionId });
      const output = () => page.evaluate(() => globalThis.__qaEcho);
      const write = (input) =>
        desktop.invoke("ssh_write", {
          sessionId,
          data: Buffer.from(input).toString("base64"),
        });
      await until(async () => (await output()) === "READY\r\n", "Missing SSH prompt");
      await write("BEFORE");
      await until(async () => (await output()) === "READY\r\nBEFORE", "Missing initial echo");
      assert(await current());
      await desktop.invoke("plugin:window|minimize", { label: "main" });
      const seconds = baseline ? 41 : 340;
      console.log("Checking minimized installed desktop", version, seconds);
      const { stdout } = await run("python", [helper, String(desktop.child.pid), String(seconds)], {
        env,
        windowsHide: true,
        timeout: (seconds + 25) * 1000,
      });
      result.window = JSON.parse(stdout);
      assert(result.window.restored && result.window.minimizedSeconds >= seconds);
      assert(await current(), "Original session missing at restore");
      result.sameSessionAtRestore = true;
      await write("AFTER");
      if (baseline) {
        await pause(3500);
        assert.equal(await output(), "READY\r\nBEFORE");
        assert(await current());
        assert.equal(count("idle-silence"), 1);
        assert.equal(count("keepalive"), 0);
        await until(
          async () => (await desktop.invoke("ssh_sessions")).length === 0,
          "Baseline did not close after idle timeout",
          40000,
        );
        assert.equal(count("expired"), 1);
        result.stalledAndClosed = true;
        report.checks.push("Old public desktop lost echo, then the original SSH session closed");
      } else {
        await until(
          async () => (await output()) === "READY\r\nBEFOREAFTER",
          "No echo after restore",
        );
        assert(await current());
        assert.equal(count("idle-silence"), 0);
        assert(count("keepalive") >= 20);
        assert.equal(count("echo"), 2);
        result.echoOnSameSession = true;
        await desktop.invoke("ssh_disconnect", { sessionId });
        report.checks.push(
          "New public desktop kept the same live SSH shell and echoed input after 340 seconds minimized",
        );
      }
      await until(() => count("closed") === 1, "Test shell was not cleaned up");
      assert.equal(count("shell"), 1);
      assert.deepEqual(await desktop.invoke("ssh_sessions"), []);
    } finally {
      result.events = events.slice(cursor);
    }
  }

  return { check, stop: () => peer.kill() };
}
