import { createHash } from "node:crypto";
import { lstat, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

// Only presence is significant. No message, prompt, tool result or credential is stored here.
export async function signalPath(session: string): Promise<string> {
  const dir = path.join(homedir(), ".local", "state", "mixagents-broker", "notices");
  await mkdir(dir, { mode: 0o700, recursive: true });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) {
    throw new Error("Invalid notice directory");
  }
  return path.join(dir, createHash("sha256").update(session).digest("hex"));
}
