import { readFileSync } from "node:fs";
// The plugin's package.json sits next to dist/ in the published package, so
// the reported version cannot drift from the released one.
const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
export const BROKER_VERSION = typeof manifest === "object" &&
    manifest !== null &&
    typeof manifest.version === "string"
    ? manifest.version
    : "0.0.0";
export const BROKER_RELEASE = `broker-subagent-${BROKER_VERSION}`;
