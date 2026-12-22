import { recordInterrupt } from "./hook-control.js";
async function run() {
    let raw = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) {
        raw += chunk;
        if (raw.length > 1_000_000)
            throw new Error("Invalid interrupt event");
    }
    const event = JSON.parse(raw);
    if (event?.hook_event_name !== "Interrupt" || event.agent_id || event.agent_type)
        return;
    if (typeof event.session_id !== "string" || !event.session_id.trim() ||
        typeof event.turn_id !== "string" || !event.turn_id.trim())
        return;
    recordInterrupt(event.session_id, event.turn_id);
}
await run().catch(() => {
    process.stdout.write(JSON.stringify({ systemMessage: "Could not notify Broker to stop its workers. Check their status." }));
});
