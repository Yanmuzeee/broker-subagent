import { MAX_BATCH_SIZE } from "./types.js";
import { constants } from "node:fs";
import { access, open, readFile, realpath, stat } from "node:fs/promises";
import { homedir, platform } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { BrokerError } from "#shared/coordination/errors";
import type {
  Access,
  BrokerConfig,
  ReasoningEffort,
  RouteConfig,
  RouteView,
} from "./types.js";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ENVIRONMENT_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ACCESS_VALUES = new Set<Access>(["read-only", "workspace-write"]);
export const WORKER_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const EFFORT_VALUES = new Set<ReasoningEffort>([
  ...WORKER_EFFORTS,
  "ultra",
]);
const FORBIDDEN_ROUTE_KEYS = [
  "apiKey",
  "api_key",
  "token",
  "bearerToken",
  "authorization",
  "httpHeaders",
  "headers",
];
const CREDENTIALS_ENVIRONMENT = "MIXAGENTS_BROKER_CREDENTIALS_JSON";

// Only the normal user installation may pick up the adjacent private file.
// A test, alternate config, or caller-provided environment must opt in explicitly.
export async function launcherEnvironment(): Promise<NodeJS.ProcessEnv> {
  const env = process.env;
  const directory = path.join(homedir(), ".config", "mixagents");
  if (env[CREDENTIALS_ENVIRONMENT] || env.MIXAGENTS_BROKER_CONFIG ||
      defaultConfigPath() !== path.join(directory, "broker.json")) {
    return env;
  }
  const file = await open(path.join(directory, "credentials.json"), constants.O_RDONLY | constants.O_NOFOLLOW)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
  if (!file) return env;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) {
      throw new BrokerError("invalid_credentials_file", "credentials.json must be a private user-owned file (0600)");
    }
    return { ...env, [CREDENTIALS_ENVIRONMENT]: await file.readFile("utf8") };
  } finally {
    await file.close();
  }
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new BrokerError("invalid_config", `${label} must be a non-empty string`);
  }
  return value.trim();
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return stringValue(value, label);
}

function expandHome(input: string): string {
  if (input === "~") {
    return homedir();
  }
  if (input.startsWith(`~${path.sep}`) || input.startsWith("~/")) {
    return path.join(homedir(), input.slice(2));
  }
  return input;
}

export function defaultConfigPath(environment = process.env): string {
  if (environment.MIXAGENTS_BROKER_CONFIG) {
    return path.resolve(expandHome(environment.MIXAGENTS_BROKER_CONFIG));
  }
  if (platform() === "win32") {
    const root = environment.APPDATA ?? path.join(homedir(), "AppData", "Roaming");
    return path.join(root, "MixAgents", "broker.json");
  }
  const root = environment.XDG_CONFIG_HOME ?? path.join(homedir(), ".config");
  return path.join(root, "mixagents", "broker.json");
}

export function defaultDataDir(environment = process.env): string {
  if (environment.MIXAGENTS_BROKER_DATA_DIR) {
    return path.resolve(expandHome(environment.MIXAGENTS_BROKER_DATA_DIR));
  }
  if (platform() === "win32") {
    const root =
      environment.LOCALAPPDATA ?? path.join(homedir(), "AppData", "Local");
    return path.join(root, "MixAgents", "Broker");
  }
  const root = environment.XDG_STATE_HOME ?? path.join(homedir(), ".local", "state");
  return path.join(root, "mixagents-broker");
}

// Copies of process.env lose native Windows case-insensitive lookup.
export function environmentValue(environment: NodeJS.ProcessEnv, name: string): string | undefined {
  if (Object.hasOwn(environment, name) && environment[name]) return environment[name];
  if (process.platform !== "win32") return undefined;
  const key = name.toLowerCase();
  return Object.entries(environment).find(([k, value]) => value && k.toLowerCase() === key)?.[1];
}

export function materializeCredentialEnvironment(
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const result = { ...environment };
  const encoded = environmentValue(environment, CREDENTIALS_ENVIRONMENT);
  if (!encoded) {
    return result;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(encoded);
  } catch {
    throw new BrokerError(
      "invalid_credential_environment",
      `${CREDENTIALS_ENVIRONMENT} must be a JSON object`,
    );
  }
  if (!isRecord(parsed)) {
    throw new BrokerError(
      "invalid_credential_environment",
      `${CREDENTIALS_ENVIRONMENT} must be a JSON object`,
    );
  }
  for (const [name, value] of Object.entries(parsed)) {
    if (!ENVIRONMENT_NAME.test(name) || typeof value !== "string" || value === "") {
      throw new BrokerError(
        "invalid_credential_environment",
        `${CREDENTIALS_ENVIRONMENT} entries must map environment-variable names to non-empty strings`,
      );
    }
    if (!environmentValue(result, name)) {
      result[name] = value;
    }
  }
  return result;
}

function parseEnvironmentHeaders(
  value: unknown,
  routeId: string,
): Record<string, string> {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    throw new BrokerError(
      "invalid_config",
      `routes.${routeId}.envHttpHeaders must be an object`,
    );
  }
  const result: Record<string, string> = {};
  for (const [header, environmentName] of Object.entries(value)) {
    const name = stringValue(
      environmentName,
      `routes.${routeId}.envHttpHeaders.${header}`,
    );
    if (!ENVIRONMENT_NAME.test(name)) {
      throw new BrokerError(
        "invalid_config",
        `routes.${routeId}.envHttpHeaders.${header} is not an environment-variable name`,
      );
    }
    result[header] = name;
  }
  return result;
}

function parseRoute(id: string, value: unknown): RouteConfig {
  if (!IDENTIFIER.test(id)) {
    throw new BrokerError(
      "invalid_config",
      `route id ${JSON.stringify(id)} must match ${IDENTIFIER.source}`,
    );
  }
  if (!isRecord(value)) {
    throw new BrokerError("invalid_config", `routes.${id} must be an object`);
  }
  for (const key of FORBIDDEN_ROUTE_KEYS) {
    if (key in value) {
      throw new BrokerError(
        "inline_credential_forbidden",
        `routes.${id}.${key} is not allowed; reference credential environment variables instead`,
      );
    }
  }

  const provider = stringValue(value.provider, `routes.${id}.provider`);
  if (!IDENTIFIER.test(provider)) {
    throw new BrokerError(
      "invalid_config",
      `routes.${id}.provider must match ${IDENTIFIER.source}`,
    );
  }
  const baseUrl = stringValue(value.baseUrl, `routes.${id}.baseUrl`);
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    throw new BrokerError("invalid_config", `routes.${id}.baseUrl is not a valid URL`);
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new BrokerError(
      "inline_credential_forbidden",
      `routes.${id}.baseUrl must not contain credentials`,
    );
  }
  const localHttp =
    parsedUrl.protocol === "http:" &&
    ["localhost", "127.0.0.1", "::1"].includes(parsedUrl.hostname);
  if (parsedUrl.protocol !== "https:" && !localHttp) {
    throw new BrokerError(
      "invalid_config",
      `routes.${id}.baseUrl must use HTTPS, except for a loopback test endpoint`,
    );
  }

  const envKey = optionalString(value.envKey, `routes.${id}.envKey`);
  if (envKey && !ENVIRONMENT_NAME.test(envKey)) {
    throw new BrokerError(
      "invalid_config",
      `routes.${id}.envKey is not an environment-variable name`,
    );
  }

  const tagsValue = value.tags ?? [];
  if (!Array.isArray(tagsValue) || !tagsValue.every((tag) => typeof tag === "string")) {
    throw new BrokerError("invalid_config", `routes.${id}.tags must be strings`);
  }
  const maxAccessValue = value.maxAccess ?? "read-only";
  if (typeof maxAccessValue !== "string" || (maxAccessValue !== "inherit" && !ACCESS_VALUES.has(maxAccessValue as Access))) {
    throw new BrokerError(
      "invalid_config",
      `routes.${id}.maxAccess must be read-only, workspace-write or inherit`,
    );
  }
  const effortValue = value.reasoningEffort;
  if (
    effortValue !== undefined &&
    (typeof effortValue !== "string" || !EFFORT_VALUES.has(effortValue as ReasoningEffort))
  ) {
    throw new BrokerError(
      "invalid_config",
      `routes.${id}.reasoningEffort is unsupported`,
    );
  }
  const contextWindowValue = value.contextWindow;
  if (
    contextWindowValue !== undefined &&
    (!Number.isSafeInteger(contextWindowValue) || (contextWindowValue as number) < 1_024)
  ) {
    throw new BrokerError(
      "invalid_config",
      `routes.${id}.contextWindow must be an integer of at least 1024`,
    );
  }

  const route: RouteConfig = {
    id,
    description: stringValue(value.description, `routes.${id}.description`),
    provider,
    providerName:
      optionalString(value.providerName, `routes.${id}.providerName`) ?? provider,
    model: stringValue(value.model, `routes.${id}.model`),
    baseUrl: parsedUrl.toString().replace(/\/$/, ""),
    envHttpHeaders: parseEnvironmentHeaders(value.envHttpHeaders, id),
    tags: tagsValue.map((tag) => tag.trim()).filter(Boolean),
    maxAccess: maxAccessValue as Access,
  };
  if (envKey) {
    route.envKey = envKey;
  }
  if (value.imageCache !== undefined && value.image_cache !== undefined) {
    throw new BrokerError("invalid_config", `routes.${id} must specify imageCache only once`);
  }
  const imageCache = value.imageCache === undefined ? value.image_cache : value.imageCache;
  if (imageCache !== undefined) {
    if (imageCache !== "auto" && imageCache !== "off") {
      throw new BrokerError("invalid_config", `routes.${id}.imageCache must be auto or off`);
    }
    route.imageCache = imageCache;
  }
  if (contextWindowValue !== undefined) {
    route.contextWindow = contextWindowValue as number;
  }
  if (value.useWorkerCatalog !== undefined && typeof value.useWorkerCatalog !== "boolean") {
    throw new BrokerError("invalid_config", `routes.${id}.useWorkerCatalog must be a boolean`);
  }
  if (value.useWorkerCatalog) {
    if (!route.contextWindow) {
      throw new BrokerError("invalid_config", `routes.${id}.useWorkerCatalog needs contextWindow`);
    }
    route.useWorkerCatalog = true;
  }
  if (value.maxOutputTokens !== undefined) {
    const limit = value.maxOutputTokens;
    if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 ||
        (route.contextWindow !== undefined && limit > route.contextWindow)) {
      throw new BrokerError("invalid_config", `routes.${id}.maxOutputTokens is invalid`);
    }
    route.maxOutputTokens = limit;
  }
  if (effortValue) {
    route.reasoningEffort = effortValue as ReasoningEffort;
  }
  return route;
}

export function parseConfig(
  input: unknown,
  configPath: string,
  environment = process.env,
): BrokerConfig {
  if (!isRecord(input)) {
    throw new BrokerError("invalid_config", "Broker configuration must be an object");
  }
  if (!isRecord(input.routes) || Object.keys(input.routes).length === 0) {
    throw new BrokerError("invalid_config", "Broker configuration needs at least one route");
  }
  const routes = Object.entries(input.routes).map(([id, value]) => parseRoute(id, value));
  const defaultRoute = optionalString(input.defaultRoute, "defaultRoute");
  if (defaultRoute && !routes.some((route) => route.id === defaultRoute)) {
    throw new BrokerError(
      "invalid_config",
      `defaultRoute ${JSON.stringify(defaultRoute)} does not exist`,
    );
  }

  const rootsValue = input.workspaceRoots ?? [];
  if (!Array.isArray(rootsValue) || !rootsValue.every((root) => typeof root === "string")) {
    throw new BrokerError("invalid_config", "workspaceRoots must be an array of paths");
  }
  const dataDirValue =
    optionalString(input.dataDir, "dataDir") ?? defaultDataDir(environment);
  const codexBin =
    optionalString(input.codexBin, "codexBin") ??
    optionalString(environment.MIXAGENTS_BROKER_CODEX_BIN, "MIXAGENTS_BROKER_CODEX_BIN") ??
    "codex";

  const result: BrokerConfig = {
    maxConcurrentAgents: MAX_BATCH_SIZE,
    path: path.resolve(configPath),
    workspaceRoots: rootsValue.map((root) => path.resolve(expandHome(root))),
    dataDir: path.resolve(expandHome(dataDirValue)),
    codexBin: expandHome(codexBin),
    routes,
  };
  if (defaultRoute) {
    result.defaultRoute = defaultRoute;
  }
  if (input.maxConcurrentAgents !== undefined) {
    const limit = input.maxConcurrentAgents;
    if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1) {
      throw new BrokerError("invalid_config", "maxConcurrentAgents must be a positive integer");
    }
    result.maxConcurrentAgents = limit;
  }
  return result;
}

export async function loadConfig(
  configPath = defaultConfigPath(),
  environment = process.env,
): Promise<BrokerConfig> {
  let contents: string;
  try {
    contents = await readFile(configPath, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new BrokerError(
      "config_missing",
      `Cannot read Broker configuration at ${configPath}: ${message}`,
    );
  }
  let parsed: unknown;
  try {
    // Windows PowerShell 5.1 writes a BOM with -Encoding UTF8.
    parsed = JSON.parse(contents.replace(/^\uFEFF/, ""));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new BrokerError("invalid_config", `Invalid JSON in ${configPath}: ${message}`);
  }
  return parseConfig(parsed, configPath, environment);
}

export function routeView(
  route: RouteConfig,
  config: BrokerConfig,
  environment = process.env,
): RouteView {
  const environmentNames = [
    ...(route.envKey ? [route.envKey] : []),
    ...Object.values(route.envHttpHeaders),
  ];
  const missingEnvironment = [...new Set(environmentNames)].filter(
    (name) => !environmentValue(environment, name),
  );
  const view: RouteView = {
    id: route.id,
    description: route.description,
    provider: route.provider,
    model: route.model,
    tags: [...route.tags],
    available: missingEnvironment.length === 0,
    missingEnvironment,
    maxAccess: route.maxAccess,
    default: config.defaultRoute === route.id,
  };
  if (route.contextWindow !== undefined) {
    view.contextWindow = route.contextWindow;
  }
  if (route.maxOutputTokens !== undefined) {
    view.maxOutputTokens = route.maxOutputTokens;
  }
  if (route.reasoningEffort !== undefined) {
    view.reasoningEffort = route.reasoningEffort;
  }
  return view;
}

function rootPathFromInput(root: string): string {
  if (root.startsWith("file:")) {
    return fileURLToPath(root);
  }
  return root;
}

export function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

export async function validateWorkspace(
  cwdInput: string,
  configuredRoots: string[],
  clientRoots: string[],
): Promise<string> {
  const cwd = await resolveWorkspace(cwdInput);

  const roots = [...configuredRoots, ...clientRoots.map(rootPathFromInput)];
  const resolvedRoots: string[] = [];
  for (const root of roots) {
    try {
      resolvedRoots.push(await realpath(path.resolve(expandHome(root))));
    } catch {
      // A stale advertised root grants nothing.
    }
  }
  if (resolvedRoots.length === 0) {
    throw new BrokerError(
      "workspace_root_required",
      "Missing live Codex authority. Advertise a trusted root or configure workspaceRoots in broker.json",
    );
  }
  if (!resolvedRoots.some((root) => isWithin(root, cwd))) {
    throw new BrokerError(
      "workspace_denied",
      `cwd ${cwd} is outside the allowed workspace roots`,
    );
  }
  return cwd;
}

export async function resolveWorkspace(cwdInput: string): Promise<string> {
  if (!path.isAbsolute(cwdInput)) {
    throw new BrokerError("invalid_workspace", "cwd must be an absolute path");
  }
  try {
    const cwd = await realpath(cwdInput);
    const info = await stat(cwd);
    if (!info.isDirectory()) {
      throw new BrokerError("invalid_workspace", `${cwdInput} is not a directory`);
    }
    await access(cwd, constants.R_OK);
    return cwd;
  } catch (error) {
    if (error instanceof BrokerError) {
      throw error;
    }
    throw new BrokerError("invalid_workspace", `Cannot resolve or read cwd ${cwdInput}`);
  }
}

export function requireRoute(config: BrokerConfig, routeId: string): RouteConfig {
  const route = config.routes.find((candidate) => candidate.id === routeId);
  if (!route) {
    throw new BrokerError("route_not_found", `Broker route ${routeId} is not configured`);
  }
  return route;
}

export function requireAccess(route: RouteConfig, requested: unknown): Access {
  if (requested === undefined && route.maxAccess === "inherit") return "inherit";
  const accessValue = requested ?? "read-only";
  if (typeof accessValue !== "string" || !ACCESS_VALUES.has(accessValue as Access)) {
    throw new BrokerError("invalid_access", "access must be read-only or workspace-write");
  }
  const result = accessValue as Access;
  if (result === "workspace-write" && route.maxAccess === "read-only") {
    throw new BrokerError(
      "access_denied",
      `route ${route.id} is capped at read-only access`,
    );
  }
  return result;
}
