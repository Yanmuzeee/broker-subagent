// Adapt the native proactive rule (prompts/src/model_messages/multi_agent.rs)
// and the critical-path split (core/src/tools/handlers/multi_agents_spec.rs)
// to Broker's opt-in, non-recursive, cross-provider workers.
export const PARALLEL_GOALS = "Idle switches alone never start work. Mid-turn off: verify stops, inspect partial work and continue solo. Mid-turn on: if enabled, replan remaining work and dispatch independent parts now. Only when enabled, prefer early parallel delegation with spawn_agent({cwd,context,tasks}). " +
    "Reassess parallel work on every user message, including mid-turn additions. " +
    "When overlap can save time or improve quality, promptly delegate independent deliverables to the configured default worker and keep the critical path moving locally. " +
    "Use up to 12 tasks per batch, one writer per output. Own key design decisions, give workers acceptance criteria, and personally verify critical diffs and risky behavior. Keep scheduling internal unless asked. Verify and integrate every requested result.";
// Native wait observes both user steering and queue-only agent_message items.
// The listener cannot advance Broker's own approval or scheduling queues.
export const WAIT_GUIDANCE = "Wait only when blocked. For passive mail when parentDelivery is available and native collaboration.wait_agent is exposed and permitted, prefer that listener (up to 30s) so user input can end the wait. " +
    "Do not spawn native workers for Broker. Use Broker wait_agent for approvals, queues, review, specific IDs, missing mail or after a timeout. " +
    "In Code Mode allow the outer yield to cover the wait. Do not poll.";
