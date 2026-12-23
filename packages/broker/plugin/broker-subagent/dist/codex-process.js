import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { BrokerError } from "#shared/coordination/errors";
const WINDOWS_TARGETS = {
    x64: {
        packageName: "@openai/codex-win32-x64",
        targetTriple: "x86_64-pc-windows-msvc",
    },
    arm64: {
        packageName: "@openai/codex-win32-arm64",
        targetTriple: "aarch64-pc-windows-msvc",
    },
};
function environmentValue(environment, name) {
    const entry = Object.entries(environment).find(([key, value]) => key.toLowerCase() === name.toLowerCase() && value);
    return entry?.[1];
}
function managedWindowsExecutable(managedRoot, arch) {
    const target = WINDOWS_TARGETS[arch];
    if (!target) {
        return undefined;
    }
    let vendorRoot;
    try {
        const requireFromCodex = createRequire(path.join(managedRoot, "package.json"));
        const platformPackage = requireFromCodex.resolve(`${target.packageName}/package.json`);
        vendorRoot = path.join(path.dirname(platformPackage), "vendor");
    }
    catch {
        vendorRoot = path.join(managedRoot, "vendor");
    }
    for (const subdir of ["bin", "codex"]) {
        const executable = path.join(vendorRoot, target.targetTriple, subdir, "codex.exe");
        if (existsSync(executable))
            return executable;
    }
    return undefined;
}
function nativeBesideShim(shim, arch) {
    if (!/^codex\.(cmd|ps1|bat)$/i.test(path.win32.basename(shim)))
        return;
    const root = path.win32.join(path.win32.dirname(shim), "node_modules", "@openai", "codex");
    return managedWindowsExecutable(root, arch);
}
function windowsPathEntry(filename, environment) {
    const searchPath = environmentValue(environment, "PATH");
    if (!searchPath) {
        return undefined;
    }
    for (const rawDirectory of searchPath.split(";")) {
        const directory = rawDirectory.trim().replace(/^"|"$/g, "");
        if (!path.win32.isAbsolute(directory)) {
            continue;
        }
        const candidate = path.win32.join(directory, filename);
        if (existsSync(candidate)) {
            return candidate;
        }
    }
    return undefined;
}
function windowsScriptSpec(command) {
    return {
        command,
        prefixArgs: [],
        launcher: "windows-command-script",
    };
}
export function resolveCodexProcess(codexBin, environment = process.env, options = {}) {
    const platform = options.platform ?? process.platform;
    const arch = options.arch ?? process.arch;
    if (platform !== "win32") {
        return { command: codexBin, prefixArgs: [] };
    }
    const extension = path.win32.extname(codexBin).toLowerCase();
    if (extension === ".cmd" || extension === ".bat" || extension === ".ps1") {
        const resolved = path.win32.isAbsolute(codexBin)
            ? codexBin
            : windowsPathEntry(codexBin, environment) ?? codexBin;
        const native = path.win32.isAbsolute(resolved) && nativeBesideShim(resolved, arch);
        if (native)
            return { command: native, prefixArgs: [] };
        if (extension === ".ps1")
            throw new BrokerError("invalid_codex_command", "Cannot resolve the PowerShell shim. Set codexBin to the full path to codex.exe.");
        return windowsScriptSpec(resolved);
    }
    if (codexBin.toLowerCase() !== "codex") {
        return { command: codexBin, prefixArgs: [] };
    }
    const managedRoot = environmentValue(environment, "CODEX_MANAGED_PACKAGE_ROOT");
    const managedExecutable = managedRoot
        ? managedWindowsExecutable(managedRoot, arch)
        : undefined;
    if (managedExecutable) {
        return { command: managedExecutable, prefixArgs: [] };
    }
    const pathExecutable = windowsPathEntry("codex.exe", environment);
    if (pathExecutable) {
        return { command: pathExecutable, prefixArgs: [] };
    }
    for (const filename of ["codex.cmd", "codex.bat", "codex.ps1"]) {
        const shim = windowsPathEntry(filename, environment);
        if (!shim)
            continue;
        const native = nativeBesideShim(shim, arch);
        if (native)
            return { command: native, prefixArgs: [] };
        if (filename !== "codex.ps1")
            return windowsScriptSpec(shim);
    }
    return { command: "codex.exe", prefixArgs: [] };
}
function windowsCommandToken(value) {
    if (/[\0\r\n"%!]/u.test(value)) {
        throw new BrokerError("invalid_codex_command", "The Windows Codex command contains characters that cannot be passed safely; configure codexBin with the full path to codex.exe");
    }
    if (/[\s&|<>^()]/u.test(value)) {
        return `"${value}"`;
    }
    return value;
}
export function buildProcessInvocation(spec, args, environment = process.env) {
    const fullArgs = [...spec.prefixArgs, ...args];
    if (spec.launcher !== "windows-command-script") {
        return {
            command: spec.command,
            args: fullArgs,
            windowsVerbatimArguments: false,
        };
    }
    const comspec = environmentValue(environment, "ComSpec") ?? "cmd.exe";
    const commandLine = `"${[
        windowsCommandToken(spec.command),
        ...fullArgs.map(windowsCommandToken),
    ].join(" ")}"`;
    return {
        command: comspec,
        args: ["/d", "/s", "/c", commandLine],
        windowsVerbatimArguments: true,
    };
}
