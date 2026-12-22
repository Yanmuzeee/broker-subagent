import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../../plugin/broker-hooks/dist/switch.js", import.meta.url));

export function submit(home, id, prompt, extra = {}) {
  return run(home, entry, {hook_event_name: "UserPromptSubmit", session_id: id, turn_id: "test-turn", prompt, ...extra});
}

export function stop(home, id, extra = {}) {
  return run(home, fileURLToPath(new URL("../../plugin/broker-hooks/dist/interrupt.js", import.meta.url)),
    {hook_event_name: "Interrupt", session_id: id, turn_id: "test-turn", ...extra});
}

function run(home, script, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [script], {
      env: { HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot },
    }, (error, stdout) => {
      if (error) return reject(error);
      try { resolve(stdout && JSON.parse(stdout).hookSpecificOutput.additionalContext); }
      catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

export function envelope(threadId, effort = "max", turn = "test-turn") {
  return { threadId, "x-codex-turn-metadata": { thread_id: threadId, turn_id: turn, reasoning_effort: effort } };
}
