import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../plugin/broker-hooks", import.meta.url));
const { hooks } = JSON.parse(await readFile(path.join(source, "hooks/hooks.json"), "utf8"));
const hash = text => createHash("sha256").update(text).digest("hex");

// Exercise both Windows launchers on Windows. On other hosts run the exact same
// Node payload, including import from an ESM package with top-level await.
const launchers = process.platform === "win32" ? ["cmd", "powershell"] : ["node"];
for (const shell of launchers) {
  test("Windows hook entry points with spaces and shell metacharacters via " + shell, async () => {
    const home = await mkdtemp(path.join(tmpdir(), "broker-hooks-"));
    const root = path.join(home, "原生 (test) & $env #100% 'quoted'");
    const marker = path.join(home, ".local/state/mixagents-broker/enabled", hash("session"));
    function run(name, payload = {}) {
      const command = hooks[name][0].hooks[0].commandWindows;
      const [bin, ...args] = shell === "cmd"
        ? [process.env.ComSpec, "/d", "/s", "/c", '"' + command + '"']
        : shell === "powershell"
          ? ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", command]
          : [process.execPath, "-e", /^node -e "([^"]+)"$/.exec(command)[1]];
      const result = spawnSync(bin, args, {
        windowsVerbatimArguments: shell === "cmd",
        cwd: home, encoding: "utf8", timeout: 15000,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home,
          USERPROFILE: home, PLUGIN_ROOT: root, TEMP: home, TMP: home },
        input: JSON.stringify({ hook_event_name: name, session_id: "session", turn_id: "turn", ...payload }),
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    }
    try {
      await cp(source, root, { recursive: true });
      assert.match(run("UserPromptSubmit", { prompt: "$broker-on test" }), /enable Broker/);
      assert.ok((await readFile(marker, "utf8")).endsWith(" new " + hash("turn")));
      assert.match(run("PostToolUse", { tool_name: "mcp__broker__wait_agent",
        tool_response: { pendingReports: ["test"] } }), /unread reports/);
      assert.equal(run("Interrupt"), "");
      assert.equal(await readFile(marker + ".stop", "utf8"), hash("turn"));
      assert.match(run("UserPromptSubmit", { prompt: "$broker-off" }), /disable Broker/);
      await assert.rejects(readFile(marker), { code: "ENOENT" });
    } finally {
      await rm(home, { recursive: true, force: true, maxRetries: 5 });
    }
  });
}
