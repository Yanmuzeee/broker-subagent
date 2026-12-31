import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { recordInterrupt, submitControl } from "../plugin/broker-hooks/dist/hook-control.js";
import {
  dispatchGuard,
  resolveMode,
} from "../plugin/broker-subagent/dist/conversation.js";

async function withHome(run) {
  const home = await mkdtemp(path.join(tmpdir(), "broker-submission-"));
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  try {
    await run();
  } finally {
    if (previous.HOME === undefined) delete process.env.HOME;
    else process.env.HOME = previous.HOME;
    if (previous.USERPROFILE === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previous.USERPROFILE;
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test("first opt-in survives same-turn follow-up and confirms only through routes", () => withHome(() => {
  const thread = "first-on";
  assert.equal(submitControl(thread, "turn-1", "on"), "initial");
  assert.equal(submitControl(thread, "turn-1"), "steered");
  assert.equal(submitControl(thread, "turn-1", "status"), "steered");
  assert.equal(submitControl(thread, "turn-1", "on"), "steered");

  const mode = resolveMode(thread, "turn-1", "max");
  assert.equal(mode.enabled, true);
  const stale = dispatchGuard(thread, mode);
  assert.doesNotThrow(() => stale());

  assert.equal(submitControl(thread, "turn-2"), "initial");
  assert.throws(() => stale(), { code: "broker_disabled" });
  const next = resolveMode(thread, "turn-2", "high");
  assert.equal(next.enabled, true);
  assert.doesNotThrow(() => dispatchGuard(thread, next)());
}));

test("unconfirmed opt-in expires on a later turn without carrying stale state", () => withHome(() => {
  const thread = "pending";
  assert.equal(submitControl(thread, "turn-1", "on"), "initial");
  assert.equal(submitControl(thread, "turn-1"), "steered");

  assert.equal(submitControl(thread, "turn-2"), "off");
  assert.equal(submitControl(thread, "turn-1"), "off");
  assert.equal(resolveMode(thread, "turn-1", "max").enabled, false);
  assert.equal(resolveMode(thread, "turn-2", "max").enabled, false);

  assert.equal(submitControl(thread, "turn-3", "on"), "initial");
  assert.equal(submitControl(thread, "turn-3"), "steered");
  assert.equal(resolveMode(thread, "turn-3", "max").enabled, true);
}));

test("denied activation is neither revisited in the same turn nor persisted", () => withHome(() => {
  const ultra = "ultra-denied";
  assert.equal(submitControl(ultra, "turn-1", "on"), "initial");
  assert.equal(submitControl(ultra, "turn-1"), "steered");
  const blocked = resolveMode(ultra, "turn-1", "ultra");
  assert.equal(blocked.enabled, false);
  assert.equal(blocked.blockedBy, "ultra");

  assert.equal(submitControl(ultra, "turn-1"), "off");
  assert.equal(submitControl(ultra, "turn-1", "status"), "off");
  assert.equal(submitControl(ultra, "turn-1", "on"), "off");
  assert.equal(resolveMode(ultra, "turn-1", "max").blockedBy, "activation_denied");
  assert.equal(submitControl(ultra, "turn-1", "off"), "steered-off");
  assert.equal(resolveMode(ultra, "turn-1", "max").enabled, false);
  assert.equal(resolveMode(ultra, "turn-1", "max").blockedBy, undefined);
  assert.equal(submitControl(ultra, "turn-2"), "off");
  assert.equal(resolveMode(ultra, "turn-2", "max").enabled, false);
  assert.equal(submitControl(ultra, "turn-2", "on"), "steered");
  assert.equal(resolveMode(ultra, "turn-2", "max").enabled, true);

  const missing = "missing-effort";
  assert.equal(submitControl(missing, "turn-1", "on"), "initial");
  assert.equal(submitControl(missing, "turn-1"), "steered");
  const absent = resolveMode(missing, "turn-1", undefined);
  assert.equal(absent.enabled, false);
  assert.equal(absent.blockedBy, "unknown_effort");
  assert.equal(submitControl(missing, "turn-1"), "off");
  assert.equal(resolveMode(missing, "turn-1", "high").enabled, false);
  assert.equal(submitControl(missing, "turn-2"), "off");
  assert.equal(resolveMode(missing, "turn-2", "high").enabled, false);
}));

test("Ultra suspends an already confirmed opt-in without persisting a pending rejection", () => withHome(() => {
  const thread = "ultra-suspended";
  assert.equal(submitControl(thread, "turn-1", "on"), "initial");
  assert.equal(resolveMode(thread, "turn-1", "max").enabled, true);
  assert.equal(submitControl(thread, "turn-2"), "initial");
  const blocked = resolveMode(thread, "turn-2", "ultra");
  assert.equal(blocked.enabled, false);
  assert.equal(blocked.blockedBy, "ultra");
  assert.equal(submitControl(thread, "turn-3"), "initial");
  assert.equal(resolveMode(thread, "turn-3", "high").enabled, true);
}));

test("explicit off clears pending and confirmed state without revival", () => withHome(() => {
  const thread = "explicit-off";
  assert.equal(submitControl(thread, "turn-1", "off"), "off");
  assert.equal(submitControl(thread, "turn-1", "on"), "steered");
  assert.equal(submitControl(thread, "turn-1"), "steered");
  assert.equal(submitControl(thread, "turn-1", "off"), "steered-off");
  assert.equal(submitControl(thread, "turn-1"), "off");
  assert.equal(resolveMode(thread, "turn-1", "max").enabled, false);

  assert.equal(submitControl(thread, "turn-2", "on"), "initial");
  assert.equal(resolveMode(thread, "turn-2", "max").enabled, true);
  assert.equal(submitControl(thread, "turn-2", "off"), "steered-off");
  assert.equal(resolveMode(thread, "turn-2", "max").enabled, false);
  assert.equal(submitControl(thread, "turn-3"), "off");
}));

test("steered off fences each generation without permanently stopping the controller turn", () => withHome(() => {
  const thread = "switching", turn = "same";
  assert.equal(submitControl(thread, turn), "off");
  for (let i = 0; i < 2; i++) {
    assert.equal(submitControl(thread, turn, "on"), "steered");
    const guard = dispatchGuard(thread, resolveMode(thread, turn, "max"));
    assert.equal(guard.interrupted(), false);
    assert.equal(submitControl(thread, turn, "off"), "steered-off");
    assert.equal(guard.interrupted(), true);
  }
  recordInterrupt(thread, turn);
  submitControl(thread, turn, "off");
  submitControl(thread, turn, "on");
  assert.equal(resolveMode(thread, turn, "max").enabled, false);
}));

test("stop blocks pending activation in its turn and stale stops do not cross turns", () => withHome(() => {
  const pending = "stop-pending";
  assert.equal(submitControl(pending, "turn-1", "on"), "initial");
  assert.equal(submitControl(pending, "turn-1"), "steered");
  recordInterrupt(pending, "turn-1");
  assert.equal(submitControl(pending, "turn-1"), "steered");
  const blocked = resolveMode(pending, "turn-1", "max");
  assert.equal(blocked.enabled, false);
  assert.equal(blocked.blockedBy, "controller_stopped");
  assert.throws(() => dispatchGuard(pending, blocked), { code: "broker_disabled" });
  assert.equal(submitControl(pending, "turn-2"), "off");
  assert.equal(resolveMode(pending, "turn-2", "max").enabled, false);

  const stale = "stop-stale";
  assert.equal(submitControl(stale, "turn-1", "on"), "initial");
  recordInterrupt(stale, "older");
  assert.equal(resolveMode(stale, "turn-1", "max").enabled, true);

  const persistent = "stop-persistent";
  assert.equal(submitControl(persistent, "turn-1", "on"), "initial");
  assert.equal(resolveMode(persistent, "turn-1", "max").enabled, true);
  recordInterrupt(persistent, "turn-1");
  assert.equal(submitControl(persistent, "turn-2"), "initial");
  assert.equal(resolveMode(persistent, "turn-2", "max").enabled, true);
}));
