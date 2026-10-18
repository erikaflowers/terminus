// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

// Home sessions: the Mini (Crew's remote host) holds the tmux sessions, and panes are windows onto
// it. A pane NEVER connects on its own. It remembers the last session it showed (block meta
// session:host / session:tmux), and while it isn't attached a bar offers Attach / Pick / dismiss.
// Attaching types an attach-only command at the pane's prompt (no exec, never creates a session),
// so detaching or a dropped connection lands back in the pane's own shell.
//
// Older builds wrote an auto-reconnect init script (`exec … tmux new-session -A`); migrateLegacyPane
// turns those into a remembered session before the pane's shell first starts.

import { agentIdentityMeta, getAgentInfo, getRemoteConfig, globalConfigAtom } from "@/app/store/agents";
import { atoms, getApi, getBlockComponentModel, WOS } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { isSafeSessionName, shellJoin, sshCommand } from "@/util/shellquote";
import { stringToBase64 } from "@/util/util";
import type { ShellIntegrationStatus } from "@/app/view/term/osc-handlers";
import * as jotai from "jotai";
import {
    buildAttachCommand,
    buildDetachClientScriptArgs,
    buildListSessionsCommand,
    buildSwitchClientScriptArgs,
    LocalHost,
    normalizeProjectName,
    parseLegacyInitScript,
    parseLocalTmuxAttach,
    parseSessionList,
    parseSshCommand,
    SshTarget,
} from "./sessionrestore-util";

export { normalizeProjectName };

export type SessionTarget = { host: string; session: string };
export type RemoteSession = { name: string; attached: number };

function blockAtom<T>(map: Map<string, jotai.PrimitiveAtom<T>>, blockId: string, init: T): jotai.PrimitiveAtom<T> {
    let a = map.get(blockId);
    if (a == null) {
        a = jotai.atom(init) as jotai.PrimitiveAtom<T>;
        map.set(blockId, a);
    }
    return a;
}

// Last ssh command seen running in each pane (from shell integration)
const detectedSshAtoms = new Map<string, jotai.PrimitiveAtom<SshTarget | null>>();
// The session a pane is attached to right now (null at its own prompt)
const attachedAtoms = new Map<string, jotai.PrimitiveAtom<SessionTarget | null>>();
// Why the last attach didn't stick ("lee isn't running on julians-mac-mini"), shown on the bar
const attachErrorAtoms = new Map<string, jotai.PrimitiveAtom<string | null>>();
// An attach we just typed: the next command start is it
const pendingAttach = new Map<string, SessionTarget & { at: number }>();
// When each pane's current command started (to tell "attach failed" from "detached after an hour")
const commandStartedAt = new Map<string, number>();

export function getDetectedSshAtom(blockId: string) {
    return blockAtom(detectedSshAtoms, blockId, null as SshTarget | null);
}
export function getAttachedAtom(blockId: string) {
    return blockAtom(attachedAtoms, blockId, null as SessionTarget | null);
}
export function getAttachErrorAtom(blockId: string) {
    return blockAtom(attachErrorAtoms, blockId, null as string | null);
}

/** "juliansiddig@julians-mac-mini.taila3dc77.ts.net" → "julians-mac-mini"; "local" → "this Mac". */
export function hostDisplayName(host: string): string {
    if (!host || host === LocalHost) {
        return "this Mac";
    }
    return host.split("@").pop().split(".")[0];
}

/** Where the sessions live: Crew's remote host, else this machine. */
export function getHomeHost(): string {
    return getRemoteConfig()?.remoteHost || LocalHost;
}

/** Same, reactive: re-renders when Crew's settings load or change. */
export function useHomeHost(): string {
    return jotai.useAtomValue(globalConfigAtom)?.remoteHost || LocalHost;
}

/** Called for every command the pane's shell starts (typed line, and the alias-expanded line if different). */
export function noteShellCommand(blockId: string, typed: string, expanded?: string) {
    commandStartedAt.set(blockId, Date.now());
    const ssh = parseSshCommand(expanded || typed) ?? parseSshCommand(typed);
    if (ssh != null) {
        globalStore.set(getDetectedSshAtom(blockId), ssh);
    }
    const pending = pendingAttach.get(blockId);
    let target: SessionTarget = null;
    if (pending && Date.now() - pending.at < 15000) {
        target = { host: pending.host, session: pending.session };
    } else if (ssh?.tmuxSession) {
        target = { host: ssh.host, session: ssh.tmuxSession };
    } else {
        const local = parseLocalTmuxAttach(expanded || typed) ?? parseLocalTmuxAttach(typed);
        if (local) {
            target = { host: LocalHost, session: local };
        }
    }
    pendingAttach.delete(blockId);
    if (target) {
        globalStore.set(getAttachedAtom(blockId), target);
        globalStore.set(getAttachErrorAtom(blockId), null);
        void rememberSession(blockId, target);
    }
}

/** The command finished: if it was an attach that failed fast, say why on the bar. */
export function noteCommandDone(blockId: string, exitCode: number | null) {
    const attached = globalStore.get(getAttachedAtom(blockId));
    const startedAt = commandStartedAt.get(blockId);
    if (attached && exitCode != null && exitCode !== 0 && startedAt && Date.now() - startedAt < 5000) {
        globalStore.set(
            getAttachErrorAtom(blockId),
            `${attached.session} isn't running on ${hostDisplayName(attached.host)} (or ssh failed).`
        );
    }
}

/** The pane's shell drew its prompt: whatever was attached has detached. */
export function notePrompt(blockId: string) {
    if (!autoResumeSeen.has(blockId)) {
        autoResumeSeen.add(blockId);
        void autoResumePane(blockId);
    }
    const was = globalStore.get(getAttachedAtom(blockId));
    if (was == null) {
        return;
    }
    globalStore.set(getAttachedAtom(blockId), null);
    if (isMatildabot(was.session)) {
        void forgetFinishedDroid(blockId, was);
    }
}

/** A droid that was /exit-ed is gone for good: forget it (the pane offers the picker again). Detached ones stay. */
async function forgetFinishedDroid(blockId: string, droid: SessionTarget) {
    const sessions = await listSessions(droid.host);
    if (sessions == null || sessions.some((s) => s.name === droid.session)) {
        return;
    }
    const meta = WOS.getObjectValue<Block>(WOS.makeORef("block", blockId))?.meta;
    if (meta?.["session:tmux"] === droid.session) {
        await RpcApi.SetMetaCommand(TabRpcClient, {
            oref: WOS.makeORef("block", blockId),
            meta: { "session:host": null, "session:tmux": null },
        });
    }
}

/** The crew agent a session belongs to (copies like lee-newsite count as Lee), or null. */
function agentNameFor(session: string): string | null {
    return isMatildabot(session) ? null : (getAgentInfo(session.split("-")[0])?.name ?? null);
}

/** Remember the pane's session, and when its agent changes, wear that agent's identity and look. */
async function rememberSession(blockId: string, target: SessionTarget) {
    const meta = WOS.getObjectValue<Block>(WOS.makeORef("block", blockId))?.meta;
    const agentName = agentNameFor(target.session);
    const sameAgent = (meta?.["agent:name"] ?? null) === agentName;
    if (
        meta?.["session:host"] === target.host &&
        meta?.["session:tmux"] === target.session &&
        !meta?.["session:off"] &&
        sameAgent
    ) {
        return;
    }
    const identity = sameAgent ? {} : await agentIdentityMeta(meta, agentName);
    await RpcApi.SetMetaCommand(TabRpcClient, {
        oref: WOS.makeORef("block", blockId),
        meta: { "session:host": target.host, "session:tmux": target.session, "session:off": null, ...identity },
    });
}

/** Dismiss (×): the pane forgets its session and stops offering one. The header button still picks. */
export async function forgetSession(blockId: string) {
    globalStore.set(getAttachErrorAtom(blockId), null);
    await RpcApi.SetMetaCommand(TabRpcClient, {
        oref: WOS.makeORef("block", blockId),
        meta: { "session:host": null, "session:tmux": null, "session:off": true },
    });
}

function shellStatusAtom(blockId: string): jotai.Atom<ShellIntegrationStatus | null> | null {
    const vm = getBlockComponentModel(blockId)?.viewModel as any;
    return vm?.termRef?.current?.shellIntegrationStatusAtom ?? null;
}

/** Before force-restarting a pane's shell: forget the old shell's state so the next attach waits for the new prompt. */
export function resetPaneState(blockId: string) {
    pendingAttach.delete(blockId);
    globalStore.set(getAttachedAtom(blockId), null);
    globalStore.set(getAttachErrorAtom(blockId), null);
    const a = shellStatusAtom(blockId);
    if (a) {
        globalStore.set(a as jotai.PrimitiveAtom<ShellIntegrationStatus | null>, null);
    }
}

/**
 * Is it safe to type at this pane? Waits briefly for its prompt. Refuses only when a command is
 * visibly running; without shell integration (e.g. Terminus started inside tmux) the state is
 * unknown, and typing into a shell that's still starting is fine (the tty buffers it).
 */
async function waitForPrompt(blockId: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    let status: ShellIntegrationStatus | null = null;
    while (Date.now() < deadline) {
        const a = shellStatusAtom(blockId);
        status = a ? globalStore.get(a) : null;
        if (status === "ready") {
            return true;
        }
        await new Promise((r) => setTimeout(r, 150));
    }
    return status !== "running-command";
}

/**
 * Attach this pane to `session` on `host` by typing the attach command at its prompt. Returns null
 * on success, or why not (the pane is busy, bad name). Never creates a session.
 */
export async function attachPane(blockId: string, host: string, session: string): Promise<string | null> {
    const cmd = buildAttachCommand(host, session, blockId);
    if (cmd == null) {
        return "Invalid host or session name.";
    }
    const current = globalStore.get(getAttachedAtom(blockId));
    if (current != null) {
        if (current.host === host && current.session === session) {
            return null;
        }
        // Already in tmux on that machine: switch this client in place (no reconnect)
        if (current.host === host) {
            return switchAttachedPane(blockId, host, session);
        }
        // Another machine: detach, then attach from the pane's own prompt
        if (!(await runAt(current.host, buildDetachClientScriptArgs(blockId)))) {
            await sendToTmux(blockId, current.host, ["d"]);
        }
        if (!(await waitFor(() => globalStore.get(getAttachedAtom(blockId)) == null, 8000))) {
            return "Couldn't detach from the current session.";
        }
    }
    if (!(await waitForPrompt(blockId, 3000))) {
        return "This pane is busy. Finish what's running, then attach.";
    }
    await rememberSession(blockId, { host, session });
    globalStore.set(getAttachErrorAtom(blockId), null);
    pendingAttach.set(blockId, { host, session, at: Date.now() });
    await RpcApi.ControllerInputCommand(TabRpcClient, {
        blockid: blockId,
        inputdata64: stringToBase64(cmd + "\r"),
    });
    return null;
}

/**
 * Resume: restart the pane's shell (clears a hung or broken connection) and attach the session it
 * remembers. The session itself lives on home and isn't touched. Returns null, else why not.
 */
export async function reattachPane(blockId: string): Promise<string | null> {
    const meta = WOS.getObjectValue<Block>(WOS.makeORef("block", blockId))?.meta;
    const host = meta?.["session:host"] as string;
    const session = meta?.["session:tmux"] as string;
    if (!host || !session) {
        return "This pane doesn't remember a session. Pick one.";
    }
    resetPaneState(blockId);
    await RpcApi.ControllerResyncCommand(TabRpcClient, {
        tabid: globalStore.get(atoms.staticTabId),
        blockid: blockId,
        forcerestart: true,
    });
    const err = await attachPane(blockId, host, session);
    globalStore.set(getAttachErrorAtom(blockId), err);
    return err;
}

// --- Auto-resume on start ---
//
// When Terminus (or a tab) starts, a pane that remembers a session tries it once, at its first
// prompt: if the session is running on home, it attaches the usual way (attach-only, typed at the
// prompt; never creates a session, never replaces the shell). Later prompts never trigger it, so
// detaching on purpose or Restart shell stays put. Any problem leaves the pane as it was (the
// session bar still offers Attach / Pick) and prints one line in the pane saying who was last.

const AutoResumeGraceMs = 3000; // keep retrying home this long, for a slow or still-waking network
const AutoResumeWindowMs = 60_000; // "on start": only prompts this soon after this tab loaded
const loadedAt = Date.now();
const autoResumeSeen = new Set<string>();

/** Print a line in the pane itself. Local to the screen only: nothing reaches the shell's input. */
function printInPane(blockId: string, text: string) {
    const vm = getBlockComponentModel(blockId)?.viewModel as any;
    vm?.termRef?.current?.terminal?.write(`\r\n\x1b[2m[Terminus] ${text}\x1b[0m\r\n`);
}

async function autoResumePane(blockId: string): Promise<void> {
    try {
        if (Date.now() - loadedAt > AutoResumeWindowMs) {
            return;
        }
        const meta = WOS.getObjectValue<Block>(WOS.makeORef("block", blockId))?.meta;
        const host = meta?.["session:host"] as string;
        const session = meta?.["session:tmux"] as string;
        if (!host || !session || meta?.["session:off"] || isMatildabot(session)) {
            return;
        }
        if (pendingAttach.has(blockId) || globalStore.get(getAttachedAtom(blockId)) != null) {
            return; // something already attached or is attaching it (Crew Attach, a pick)
        }
        const where = `${session} @ ${hostDisplayName(host)}`;
        const deadline = Date.now() + AutoResumeGraceMs;
        let sessions = await listSessions(host);
        while (sessions == null && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 500));
            sessions = await listSessions(host);
        }
        if (sessions == null) {
            printInPane(blockId, `Couldn't reach ${hostDisplayName(host)} to resume. Last session: ${where}.`);
            return;
        }
        if (!sessions.some((s) => s.name === session)) {
            printInPane(blockId, `Last session ${where} isn't running.`);
            return;
        }
        // the user may have started something meanwhile: then leave the pane alone
        const now = WOS.getObjectValue<Block>(WOS.makeORef("block", blockId))?.meta;
        if (now?.["session:tmux"] !== session || globalStore.get(getAttachedAtom(blockId)) != null) {
            return;
        }
        const status = shellStatusAtom(blockId);
        if (status && globalStore.get(status) === "running-command") {
            printInPane(blockId, `Didn't resume ${where}: this pane is busy.`);
            return;
        }
        const err = await attachPane(blockId, host, session);
        if (err) {
            printInPane(blockId, `Couldn't resume ${where}: ${err}`);
        }
    } catch (e) {
        console.warn("[auto-resume] failed", blockId, e);
    }
}

async function waitFor(cond: () => boolean, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (cond()) return true;
        await new Promise((r) => setTimeout(r, 100));
    }
    return cond();
}

const prefixCache = new Map<string, string>();

/** The tmux prefix on `host` as the byte a terminal sends ("C-b" → \x02); Ctrl-b if it can't be read. */
async function getTmuxPrefix(host: string): Promise<string> {
    if (prefixCache.has(host)) {
        return prefixCache.get(host);
    }
    let key = "C-b";
    const args = ["sh", "-c", `PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"; tmux show -gv prefix 2>/dev/null`];
    const cmd =
        !host || host === LocalHost
            ? shellJoin(args)
            : sshCommand(host, args, { sshOpts: ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5"] });
    try {
        const out = ((await getApi().execCommand(cmd)).stdout ?? "").trim();
        if (/^C-[a-z]$/.test(out)) key = out;
    } catch {}
    const byte = String.fromCharCode(key.charCodeAt(2) - 96);
    prefixCache.set(host, byte);
    return byte;
}

/** Run `args` (sh -c …) on `host`; true if it exited 0. */
async function runAt(host: string, args: string[] | null): Promise<boolean> {
    if (args == null) return false;
    const cmd =
        !host || host === LocalHost
            ? shellJoin(args)
            : sshCommand(host, args, { sshOpts: ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5"] });
    try {
        return (await getApi().execCommand(cmd)).code === 0;
    } catch {
        return false;
    }
}

/**
 * Fallback for panes attached before the client record existed: type the tmux prefix, then each
 * chunk with a pause (tmux drops keys that arrive in the same burst as the prefix/prompt opening).
 */
async function sendToTmux(blockId: string, host: string, chunks: string[]) {
    const prefix = await getTmuxPrefix(host);
    for (const chunk of [prefix, ...chunks]) {
        await RpcApi.ControllerInputCommand(TabRpcClient, { blockid: blockId, inputdata64: stringToBase64(chunk) });
        await new Promise((r) => setTimeout(r, 250));
    }
}

/** Pane is attached on `host`: move its tmux client to `session` (exact name) via tmux's command prompt. */
async function switchAttachedPane(blockId: string, host: string, session: string): Promise<string | null> {
    if (!isSafeSessionName(session)) {
        return "Invalid session name.";
    }
    const sessions = await listSessions(host);
    if (sessions != null && !sessions.some((s) => s.name === session)) {
        return `${session} isn't running on ${hostDisplayName(host)}.`;
    }
    // Exact: the tty this pane's attach recorded on that machine. Else type it via tmux's prompt.
    if (!(await runAt(host, buildSwitchClientScriptArgs(blockId, session)))) {
        await sendToTmux(blockId, host, [":", `switch-client -t '=${session}'`, "\r"]);
    }
    globalStore.set(getAttachedAtom(blockId), { host, session });
    globalStore.set(getAttachErrorAtom(blockId), null);
    await rememberSession(blockId, { host, session });
    return null;
}

/** tmux sessions on `host` ("local" = this machine), or null if they couldn't be listed. */
export async function listSessions(host: string): Promise<RemoteSession[] | null> {
    const cmd =
        !host || host === LocalHost
            ? `PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"; ${shellJoin(["tmux", "ls", "-F", "#{session_name}|#{session_attached}"])} 2>/dev/null`
            : buildListSessionsCommand(host);
    try {
        const result = await getApi().execCommand(cmd);
        if (result.code !== 0 && !result.stdout) {
            // tmux ls exits 1 with no server running: that's "no sessions", not an error
            return host === LocalHost ? [] : null;
        }
        return parseSessionList(result.stdout);
    } catch {
        return null;
    }
}

const migrated = new Set<string>();

/**
 * Before a pane's shell first starts: if it carries an old auto-reconnect init script, drop it and
 * keep what it pointed at as the pane's remembered session. Idempotent; cheap when there's nothing to do.
 */
export async function migrateLegacyPane(blockId: string): Promise<void> {
    if (migrated.has(blockId)) {
        return;
    }
    migrated.add(blockId);
    const meta = WOS.getObjectValue<Block>(WOS.makeORef("block", blockId))?.meta;
    const legacy = parseLegacyInitScript(meta?.["cmd:initscript.zsh"]);
    if (legacy == null) {
        return;
    }
    const hasSession = !!(meta?.["session:host"] && meta?.["session:tmux"]);
    await RpcApi.SetMetaCommand(TabRpcClient, {
        oref: WOS.makeORef("block", blockId),
        meta: {
            "cmd:initscript.zsh": null,
            ...(hasSession ? {} : { "session:host": legacy.host, "session:tmux": legacy.session }),
        },
    });
}

/**
 * Start an agent's session where the sessions live, the way `launch <agent> [project]` does on the
 * Mini: a detached tmux session (`<agent>`, or `<agent>-<project>` for a second copy) in that
 * machine's agent folder, running `clauded`. Returns null on success, else why not. Does nothing
 * if the session already exists.
 */
export async function launchAgentAtHome(host: string, agent: string, project?: string): Promise<string | null> {
    const session = project ? `${agent}-${project}` : agent;
    if (!isSafeSessionName(agent) || !isSafeSessionName(session)) {
        return "Invalid agent or project name.";
    }
    const script =
        `PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"; ` +
        `tmux has-session -t "=$1" 2>/dev/null && exit 0; ` +
        `d="$HOME/claude projects/Matilda/agent-$2"; [ -d "$d" ] || d="$HOME"; ` +
        `tmux new-session -d -s "$1" -c "$d" && tmux send-keys -t "=$1:" 'unset CLAUDECODE && clauded' Enter`;
    const args = ["sh", "-c", script, "sh", session, agent];
    const cmd =
        !host || host === LocalHost
            ? shellJoin(args)
            : sshCommand(host, args, { sshOpts: ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5"] });
    try {
        const result = await getApi().execCommand(cmd);
        return result.code === 0 ? null : `Couldn't start ${session} on ${hostDisplayName(host)}.`;
    } catch {
        return `Couldn't start ${session} on ${hostDisplayName(host)}.`;
    }
}

/** Agents that can be launched on `host`: its ~/claude projects/Matilda/agent-* folders. Null if unreachable. */
export async function listAgentsAtHome(host: string): Promise<string[] | null> {
    const script = `for d in "$HOME/claude projects/Matilda"/agent-*/; do [ -d "$d" ] || continue; b=\${d%/}; echo "\${b##*/agent-}"; done`;
    const args = ["sh", "-c", script];
    const cmd =
        !host || host === LocalHost
            ? shellJoin(args)
            : sshCommand(host, args, { sshOpts: ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5"] });
    try {
        const result = await getApi().execCommand(cmd);
        if (result.code !== 0) {
            return null;
        }
        return (result.stdout ?? "")
            .split("\n")
            .map((l) => l.trim().toLowerCase())
            .filter((n) => isSafeSessionName(n) && n !== MatildabotName); // droids are numbered, see launchBotAndAttach
    } catch {
        return null;
    }
}

/** New session: start `agent` (or a copy, `<agent>-<project>`) like `launch`, then attach this pane. */
export async function launchAndAttach(
    blockId: string,
    host: string,
    agent: string,
    project?: string
): Promise<string | null> {
    const err = await launchAgentAtHome(host, agent, project);
    if (err) {
        return err;
    }
    return attachPane(blockId, host, project ? `${agent}-${project}` : agent);
}


/** Matilda's throwaway utility droids: sessions matildabot-NNN, all launched from agent-matildabot. */
export const MatildabotName = "matildabot";

export function isMatildabot(session: string): boolean {
    return /^matildabot-\d+$/.test(session ?? "");
}

/**
 * Start the next numbered droid where sessions live (dotfiles' `matildabot --detach`, which picks
 * matildabot-NNN and runs claude as the session itself, so /exit ends it), then attach this pane.
 */
export async function launchBotAndAttach(blockId: string, host: string): Promise<string | null> {
    const args = ["sh", "-c", `"$HOME/claude projects/dotfiles/scripts/matildabot" --detach`];
    const cmd =
        !host || host === LocalHost
            ? shellJoin(args)
            : sshCommand(host, args, { sshOpts: ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5"] });
    let name: string;
    try {
        const result = await getApi().execCommand(cmd);
        name = (result.stdout ?? "").trim().split("\n").pop();
        if (result.code !== 0 || !isMatildabot(name)) {
            return `Couldn't start a Matildabot on ${hostDisplayName(host)} (is dotfiles' scripts/matildabot there?).`;
        }
    } catch {
        return `Couldn't start a Matildabot on ${hostDisplayName(host)}.`;
    }
    return attachPane(blockId, host, name);
}
