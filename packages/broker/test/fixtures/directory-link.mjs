import { symlink } from "node:fs/promises";

// Windows may require a privilege for symlinks. A junction still exercises
// realpath traversal to the same directory without skipping the boundary check.
export async function linkDirectory(target, link) {
  try {
    await symlink(target, link, "dir");
  } catch (error) {
    if (process.platform !== "win32" || error.code !== "EPERM") throw error;
    await symlink(target, link, "junction");
  }
}
