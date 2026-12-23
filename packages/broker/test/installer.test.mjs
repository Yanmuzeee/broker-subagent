import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { resolveCodexExecutable } from "../scripts/install.mjs";

async function put(file, text = "MZ") {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return file;
}
const triple = arch => arch === "x64" ? "x86_64-pc-windows-msvc" : "aarch64-pc-windows-msvc";

test("Windows resolves native codex.exe from npm shims for x64 and arm64", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "broker-installer-"));
  try {
    for (const [arch, shim] of [["x64", "codex.cmd"], ["arm64", "codex.ps1"]]) {
      const prefix = path.join(root, arch);
      const main = path.join(prefix, "node_modules", "@openai", "codex");
      const platform = arch === "x64"
        ? path.join(main, "node_modules", "@openai", `codex-win32-${arch}`)
        : path.join(prefix, "node_modules", "@openai", `codex-win32-${arch}`);
      await put(path.join(main, "package.json"), "{}");
      await put(path.join(platform, "package.json"), "{}");
      const executable = await put(path.join(platform, "vendor", triple(arch), "bin", "codex.exe"));
      await put(path.join(prefix, shim), "@echo off\r\n");
      assert.equal(resolveCodexExecutable({ PATH: prefix }, { platform: "win32", arch }), executable);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Windows resolves native PATH tools and explicit absolute MIXAGENTS_BROKER_CODEX_BIN", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "broker-installer-"));
  try {
    const native = await put(path.join(root, "native", "codex.exe"));
    assert.equal(resolveCodexExecutable({ PATH: path.dirname(native) }, { platform: "win32", arch: "x64" }), native);
    const explicit = await put(path.join(root, "explicit", "codex.exe"));
    assert.equal(
      resolveCodexExecutable({ MIXAGENTS_BROKER_CODEX_BIN: explicit }, { platform: "win32", arch: "arm64" }),
      explicit,
    );
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Windows errors name codex.exe when no native executable is available", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "broker-installer-"));
  try {
    const shim = await put(path.join(root, "shim", "codex.cmd"), "@echo off\r\n");
    assert.throws(
      () => resolveCodexExecutable({ PATH: path.dirname(shim) }, { platform: "win32", arch: "x64" }),
      /codex\.exe/,
    );
    assert.throws(
      () => resolveCodexExecutable(
        { MIXAGENTS_BROKER_CODEX_BIN: path.join(root, "missing", "codex.exe") },
        { platform: "win32", arch: "x64" },
      ),
      /codex\.exe/,
    );
  } finally { await rm(root, { recursive: true, force: true }); }
});
