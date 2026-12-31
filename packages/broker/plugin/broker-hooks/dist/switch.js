import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { submitControl } from "./hook-control.js";
// UserPromptSubmit omits effort. The index can silence a hint, never grant access.
async function ultraHint(thread) {
    const home = process.env.CODEX_SQLITE_HOME || process.env.CODEX_HOME || path.join(homedir(), ".codex");
    if (!path.isAbsolute(home))
        return false;
    const file = path.join(home, "state_5.sqlite");
    try {
        const info = lstatSync(file);
        if (!info.isFile() || (process.getuid && info.uid !== process.getuid()))
            return false;
        const { DatabaseSync } = await import("node:sqlite");
        const db = new DatabaseSync(file, { readOnly: true });
        try {
            const row = db.prepare("SELECT reasoning_effort FROM threads WHERE id = ?").get(thread);
            return row?.reasoning_effort === "ultra";
        }
        finally {
            db.close();
        }
    }
    catch {
        return false;
    }
}
// Keep this package self-contained. Detailed, evolving guidance lives in the core MCP and skills.
function delegationHint(steered) {
    return steered
        ? "New input during this turn. Separate new work from corrections, questions and cancellations. If an independent goal saves time, dispatch it now with its own scope and disjoint outputs. Continue unaffected work and verify results."
        : "Reassess parallel work on every user message. When useful, delegate independent deliverables early, guide key decisions and personally verify results. Respect opt-outs.";
}
function parse(prompt) {
    const text = prompt.trim();
    if (/^(?:开启|打开|启用)\s*(?:子代理|broker)$/i.test(text))
        return { command: "on", task: false };
    if (/^(?:关闭|禁用)\s*(?:子代理|broker)$/i.test(text))
        return { command: "off", task: false };
    if (/^(?:查看|查询)?\s*(?:子代理|broker)\s*状态$/i.test(text))
        return { command: "status", task: false };
    // Keep task text in the original user message only. A desktop skill link
    // must identify the same action in its label and its directory.
    const normalized = text
        .replace(/^ {0,3}>[^\n]*|```[\s\S]*?(?:```|(?![\s\S]))|`[^`\n]*`|“[^”\n]*”|"[^"\n]*"|'[^'\n]*'/gm, "\ufffc")
        .replace(/\[[$@]?(?:(?:codex-)?broker-subagent:)?(broker(?:-on|-off|-status)?)\]\([^()\n]{0,2048}[/\\]\1[/\\]SKILL\.md\)/gi, (_, skill) => " $" + skill + " ")
        .trim();
    if (/^[\/@$]?[ \t]*(?:(?:codex-)?broker-subagent:)?broker$/i.test(normalized))
        return { command: "status", task: false };
    const commands = new Set();
    const rest = normalized.replace(/(?:^|(?<=[\s，。；：、！？,;!?:\u3400-\u9fff]))(?:[$@][ \t]*|\/|^)(?:(?:codex-)?broker-subagent:)?broker(?:[ \t\u00a0\u202f]+|-|\/)(on|off|status)(?=$|[\s，。；：、！？,;!?:\u3400-\u9fff])/gi, (token, action, offset) => {
        const before = normalized.slice(Math.max(0, offset - 40), offset);
        if (/(?:\bexample|\bexplain|示例|举例|解释|不要|别)\s*$/i.test(before))
            return token;
        commands.add(action.toLowerCase());
        return " ";
    }).trim();
    if (commands.size !== 1 || /^(?:on|off|status)$/i.test(rest))
        return;
    const [command] = commands;
    if (command)
        return { command, task: /[^\s，。；：、！？,;!?:]/.test(rest) };
}
function output(additionalContext) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext } }));
}
async function run() {
    let raw = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) {
        raw += chunk;
        if (raw.length > 8_000_000)
            return;
    }
    const input = JSON.parse(raw);
    if (input?.hook_event_name !== "UserPromptSubmit" || input.agent_id || input.agent_type ||
        typeof input.session_id !== "string" || !input.session_id.trim() || typeof input.prompt !== "string")
        return;
    const control = parse(input.prompt);
    const command = control?.command;
    if (typeof input.turn_id !== "string" || !input.turn_id)
        return;
    const submission = submitControl(input.session_id, input.turn_id, command);
    // Rotate the generation even on silent turns to fence old queued starts.
    if (!command && await ultraHint(input.session_id))
        return;
    // Only fixed wording enters developer context. A pre-check describes intent,
    // never a successful change before the live routes result is known.
    const intent = command === "on" ? "enable Broker for this chat and verify it"
        : command === "off" ? "disable Broker for this chat and verify it" : "check whether Broker is enabled for this chat";
    const intro = "First tell the user you will " + intent +
        (control?.task ? " before continuing the task." : ".") +
        " Use the conversation language. Avoid skill names, tool names and internal scheduling details. ";
    if (command === "off") {
        output(intro + "User requested Broker off. The local hook cleared opt-in. Call broker routes once now. " +
            "Only confirm Broker is off for this chat if sessionKnown and enabled=false. Otherwise report verification failed. " +
            (submission === "steered-off"
                ? "This chat's workers were signalled to stop. Verify zero running and queued before overlapping edits. If needed, wait for stops and report unresolved work. Check partial results, diffs and retained terminals, then take over and continue the current task yourself without delegation. Never restart stopped workers."
                : control?.task ? "Continue the user's task now without Broker." : "Acknowledge briefly. Do not start or resume work."));
    }
    else if (command === "on" && (control?.task || submission === "steered")) {
        output(intro + "User requested Broker on with a task. Call broker routes once now. Continue the user's task in this turn. " +
            "If blocked or unavailable, explain briefly and continue without Broker. Ultra always disables Broker. " +
            "Only if sessionKnown and enabled, confirm Broker is on once and apply this guidance. " +
            (submission === "steered"
                ? "New input during this turn. Immediately replan unfinished work. Proactively dispatch useful independent parts now, avoid duplicate work, and continue the critical path yourself. Verify results. Never revive stopped or unrelated tasks."
                : delegationHint(false)));
    }
    else if (command) {
        output(intro + "User requested Broker " + command + ". Call the read-only broker routes tool now to check the host effort. " +
            "If blockedBy is ultra, explain that Ultra uses native subagents and Broker is unavailable. " +
            "If unknown_effort, report that Broker is disabled because the effort could not be verified. Otherwise report the verified Broker state. Never confirm on without sessionKnown and enabled=true. " +
            "Never claim activation without checking. This control alone starts no work. Never resume past tasks.");
    }
    else if (submission !== "off") {
        output("Broker opt-in exists. This reminder applies only to this turn. On Ultra, skip routine Broker checks and use native delegation only. Honor opt-outs and never automatically resume stopped work. " +
            "Only when enabled, use the configured default worker after one live routes.enabled check this turn. " +
            delegationHint(submission === "steered"));
    }
    else {
        output("Broker is OFF for this chat. Do not dispatch or send new Broker work. Collect in-flight results if needed. Native Codex behavior is unchanged.");
    }
}
await run().catch(() => output("Broker state could not be confirmed. Do not dispatch. Report the error without claiming a change."));
