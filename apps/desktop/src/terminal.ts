import type { Terminal as Xterm, ITerminalOptions } from "@xterm/xterm";
import type { FitAddon as Fit } from "@xterm/addon-fit";
import { translate } from "./i18n.js";
import { activeTheme, applyTheme, parseTheme, readTheme, type Theme } from "./theme.js";
import { terminalTheme } from "./terminal-theme.js";

interface TerminalSession {
  id: string;
  cwd: string;
  shell?: string;
  remote?: boolean;
}

interface RemoteTerminalTarget {
  id: string;
  name: string;
  kind: "ssh" | "wsl";
  directory: string;
  scope: string;
  available: boolean;
}

interface TerminalEvent {
  id: string;
  kind: "output" | "exit";
  data?: string;
  exitCode?: number;
}

interface NativeTerminalBridge {
  PickWorkspace(): Promise<string>;
  ListRemoteTerminalTargets?(): Promise<RemoteTerminalTarget[]>;
  OpenRemoteTerminal?(hostID: string, scope: string, cols: number, rows: number): Promise<TerminalSession>;
  TerminalStartDirectory?(workspaceID: string): Promise<string>;
  OpenContextTerminal?(workspaceID: string, cols: number, rows: number): Promise<TerminalSession>;
  OpenTerminal(cwd: string, cols: number, rows: number): Promise<TerminalSession>;
  WriteTerminal(id: string, data: string): Promise<void>;
  ResizeTerminal(id: string, cols: number, rows: number): Promise<void>;
  CloseTerminal(id: string): Promise<void>;
}

interface NativeEvents {
  EventsOn(topic: string, handler: (event: TerminalEvent) => void): () => void;
}

interface TerminalHost extends Window {
  go?: { main?: { Runtime?: NativeTerminalBridge } };
  runtime?: NativeEvents;
}

interface TerminalWindow extends TerminalHost {
  Terminal: typeof Xterm;
  FitAddon: { FitAddon: typeof Fit };
}

const EVENT_TOPIC = "clawen:terminal";
const MAX_INPUT_BYTES = 64 * 1024;
const MAX_PENDING_INPUT_BYTES = 128 * 1024;
const MAX_PENDING_OUTPUT_BYTES = 1024 * 1024;
const MIN_DIMENSION = 2;
const MAX_DIMENSION = 500;
const RESIZE_DELAY_MS = 100;

function embeddedParent(): Window | null {
  try {
    return window.parent !== window && window.parent.location.origin === location.origin ? window.parent : null;
  } catch {
    return null;
  }
}

function element<T extends HTMLElement>(id: string): T {
  const result = document.getElementById(id);

  if (!result) {
    throw new Error(`Missing terminal element: ${id}`);
  }

  return result as T;
}

function resolveHost(): { bridge: NativeTerminalBridge; events: NativeEvents } | null {
  const candidates = [window as TerminalHost];

  try {
    if (window.parent !== window && window.parent.location.origin === window.location.origin) {
      candidates.push(window.parent as TerminalHost);
    }
  } catch {
    // An unrelated embedding page must never control the native terminal.
  }

  for (const host of candidates) {
    const bridge = host.go?.main?.Runtime;
    const events = host.runtime;

    if (bridge && typeof bridge.OpenTerminal === "function" && events?.EventsOn) {
      return { bridge, events };
    }
  }

  return null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function dimension(value: number): number {
  return Math.max(MIN_DIMENSION, Math.min(MAX_DIMENSION, value));
}

function decodeOutput(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), value => value.charCodeAt(0));
}

class TerminalView {
  private readonly hostSelect = element<HTMLSelectElement>("terminalHostSelect");
  private readonly chooseButton = element<HTMLButtonElement>("chooseWorkspace");
  private readonly openButton = element<HTMLButtonElement>("openTerminal");
  private readonly closeButton = element<HTMLButtonElement>("closeTerminal");
  private readonly pathLabel = element("workspacePath");
  private readonly shellLabel = element("terminalShellName");
  private readonly openLabel = element("openTerminalLabel");
  private readonly clearButton = element<HTMLButtonElement>("clearTerminal");
  private readonly expandButton = element<HTMLButtonElement>("expandTerminal");
  private readonly hideButton = element<HTMLButtonElement>("hideTerminal");
  private readonly emptyTitle = element("terminalEmptyTitle");
  private readonly emptyText = element("terminalEmptyText");
  private readonly parent = embeddedParent();
  private readonly statusLabel = element("terminalStatus");
  private readonly container = element("terminalContainer");
  private readonly terminal: Xterm;
  private readonly fit: Fit;
  private readonly observer: ResizeObserver;
  private readonly encoder = new TextEncoder();
  private readonly host = resolveHost();
  private unsubscribe: (() => void) | null = null;
  private directory = "";
  private remoteTargets = new Map<string, RemoteTerminalTarget>();
  private remoteTarget: RemoteTerminalTarget | null = null;
  private targetRequest = 0;
  private activeRemote = false;
  private workspaceID = this.parent?.document.getElementById("terminalDock")?.dataset.workspaceId || "";
  private directoryWorkspaceID = "";
  private directoryRequest = 0;
  private initialStartRequested = false;
  private initialStartHandled = false;
  private startAttempted = false;
  private directoryFailed = false;
  private dockVisible = false;
  private hasOpened = false;
  private manualDirectory = false;
  private sessionID: string | null = null;
  private opening = false;
  private choosing = false;
  private closing = false;
  private disposed = false;
  private earlyEvents: TerminalEvent[] = [];
  private earlyBytes = 0;
  private earlyOverflow = false;
  private pendingOutput = 0;
  private pendingInput = 0;
  private inputTail: Promise<void> = Promise.resolve();
  private resizeTimer = 0;
  private dockLifecycle = "";

  constructor() {
    const webview = window as unknown as TerminalWindow;
    applyTheme(readTheme());
    const options: ITerminalOptions = {
      fontFamily: '"Cascadia Mono", Consolas, "Liberation Mono", monospace',
      fontSize: 13,
      lineHeight: 1.25,
      cursorBlink: !matchMedia("(prefers-reduced-motion: reduce)").matches,
      disableStdin: true,
      scrollback: 2000,
      theme: terminalTheme(activeTheme()),
      linkHandler: { activate: () => undefined },
    };

    this.terminal = new webview.Terminal(options);
    this.fit = new webview.FitAddon.FitAddon();
    this.terminal.loadAddon(this.fit);
    this.terminal.open(this.container);

    this.observer = new ResizeObserver(() => {
      this.fitVisible();
      this.maybeStart();
    });
    this.observer.observe(this.container);
    this.fitVisible();

    this.hostSelect.addEventListener("change", () => this.selectRemoteTarget());
    this.chooseButton.addEventListener("click", () => void this.choose());
    this.openButton.addEventListener("click", () => void this.open());
    this.closeButton.addEventListener("click", () => void this.close());
    this.clearButton.addEventListener("click", () => this.terminal.clear());
    this.hideButton.addEventListener("click", () => this.postToDock("clawen:terminal-dock-hide"));
    this.expandButton.addEventListener("click", () => this.postToDock("clawen:terminal-dock-expand"));

    window.addEventListener("message", event => {
      if (event.source !== this.parent || event.origin !== location.origin || event.data?.type !== "clawen:terminal-dock-state") return;
      this.applyDockState(parseTheme(event.data.theme), event.data.expanded === true);
      const workspaceID = event.data.workspaceID;
      if (typeof workspaceID === "string" && workspaceID.length <= 128) this.setWorkspace(workspaceID);
      const wasVisible = this.dockVisible;
      this.dockVisible = event.data.visible === true;
      if (this.dockVisible && !wasVisible) void this.refreshRemoteTargets();
      if (event.data.startRequested === true) {
        this.initialStartRequested = true;
        if (event.data.startWorkspaceID !== this.workspaceID || this.directoryFailed) this.initialStartHandled = true;
      }
      this.updateButtons();
      this.maybeStart();
    });
    this.postToDock("clawen:terminal-dock-ready");

    this.terminal.attachCustomKeyEventHandler(event => {
      // Some input methods emit U+00A0 for a normal physical Space key.
      // Bash does not treat that character as a separator. Correct this
      // unmodified key only; never rewrite paste or IME composition text.
      if (event.type !== "keydown" || event.code !== "Space" || event.key !== "\u00a0" ||
          event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) {
        return true;
      }

      event.preventDefault();
      this.terminal.input(" ", true);
      return false;
    });

    this.terminal.onData(data => this.write(data));
    this.terminal.onResize(() => this.scheduleResize());

    if (this.host) {
      this.unsubscribe = this.host.events.EventsOn(EVENT_TOPIC, event => this.receive(event));
      void this.refreshDirectory();
      void this.refreshRemoteTargets();
    } else {
      this.emptyTitle.textContent = translate("native_terminal_local_terminal");
      this.emptyText.textContent = translate("native_terminal_open_clawen_desktop_to_use_the_terminal");
      this.status(translate("native_terminal_desktop_required"));
    }

    this.updateButtons();

    window.addEventListener("pagehide", () => this.dispose(), { once: true });
  }

  private postToDock(type: string): void {
    this.parent?.postMessage({ type }, location.origin === "null" ? "*" : location.origin);
  }

  private fitVisible(): void {
    if (this.container.clientWidth > 0 && this.container.clientHeight > 0) this.fit.fit();
  }

  private applyDockState(mode: Theme, expanded: boolean): void {
    if (activeTheme() !== mode) {
      applyTheme(mode);
      this.terminal.options.theme = terminalTheme(mode);
    }

    this.hideButton.hidden = false;
    this.expandButton.hidden = false;
    const label = expanded ? translate("native_terminal_restore_terminal_size") : translate("native_terminal_expand_terminal");
    this.expandButton.title = label;
    this.expandButton.setAttribute("aria-label", label);
    this.expandButton.setAttribute("aria-pressed", String(expanded));
  }

  private status(text: string, quiet = false): void {
    this.statusLabel.dataset.quiet = String(quiet);
    this.statusLabel.textContent = text;
    this.statusLabel.title = text;
  }

  private updateButtons(): void {
    const busy = this.choosing || this.opening || this.closing;
    const active = this.sessionID !== null;
    this.hostSelect.disabled = busy || active;
    this.chooseButton.disabled = !this.host || busy || active || !!this.remoteTarget;
    this.openButton.disabled = !this.host || !this.directoryReady() || busy || active || this.pendingOutput > 0;
    this.closeButton.disabled = busy || !active;
    const closeLabel = this.activeRemote ? translate("native_terminal_disconnect_remote_terminal")
      : translate("native_terminal_stop_terminal_session_ends_the_shell");
    this.closeButton.title = closeLabel;
    this.closeButton.setAttribute("aria-label", closeLabel);
    const canResolve = !!this.host?.bridge.TerminalStartDirectory && !!this.host.bridge.OpenContextTerminal;
    const awaitingInitialStart = canResolve && this.initialStartRequested && !this.initialStartHandled;
    this.openButton.hidden = active || this.opening || awaitingInitialStart || !this.host;
    this.closeButton.hidden = !active;
    this.clearButton.hidden = !active;
    this.clearButton.disabled = busy || !active;
    const openLabel = this.startAttempted ? translate("native_terminal_restart_shell") : translate("native_terminal_start_shell");
    this.openButton.title = openLabel;
    this.openButton.setAttribute("aria-label", openLabel);
    this.openLabel.textContent = this.startAttempted ? translate("native_terminal_restart") : translate("native_terminal_start");
    document.body.dataset.terminalRunning = String(active);
    document.body.dataset.terminalHistory = String(this.hasOpened);
    const terminalActive = active || this.opening;
    document.body.dataset.terminalActive = String(terminalActive);
    document.body.dataset.terminalBusy = String(busy);

    const lifecycle = String(terminalActive) + ':' + String(busy);
    if (this.dockLifecycle !== lifecycle) {
      this.dockLifecycle = lifecycle;
      this.parent?.postMessage({
        type: "clawen:terminal-lifecycle",
        active: terminalActive,
        busy,
      }, location.origin === "null" ? "*" : location.origin);
    }
    this.terminal.options.disableStdin = !active || busy;
  }

  // Only the first explicit dock-open gesture can start a new shell automatically.
  // Never react to app startup, workspace switches or hidden layout changes alone.
  private maybeStart(): void {
    if (this.remoteTarget || !this.initialStartRequested || this.initialStartHandled || !this.dockVisible ||
        !this.host?.bridge.TerminalStartDirectory || !this.host.bridge.OpenContextTerminal ||
        !this.directoryReady() || this.opening || this.choosing || this.closing || this.sessionID || this.disposed ||
        !this.container.clientWidth || !this.container.clientHeight) return;

    this.initialStartHandled = true;
    void this.open();
  }

  private directoryReady(): boolean {
    if (this.remoteTarget) {
      return this.remoteTarget.available && !!this.remoteTarget.scope && this.directory === this.remoteTarget.directory;
    }
    return !!this.directory && this.directoryWorkspaceID === this.workspaceID;
  }

  private setWorkspace(workspaceID: string): void {
    if (this.workspaceID === workspaceID) return;

    this.workspaceID = workspaceID;
    if (this.remoteTarget) return;
    this.directoryRequest++;
    this.manualDirectory = false;
    // The running/starting shell keeps its actual CWD until it closes.
    // Otherwise invalidate the label even if a native picker is pending.
    if (!this.sessionID && !this.opening && !this.closing) this.setDirectory("");
    this.updateButtons();
    void this.refreshDirectory();
  }

  private setDirectory(path: string, workspaceID = this.workspaceID, manual = this.manualDirectory): void {
    this.directory = path;
    this.directoryWorkspaceID = workspaceID;
    const home = !manual && !workspaceID;
    const leaf = path.split(/[\\/]/).filter(Boolean).at(-1) || path;
    const shortened = path.length > 34 ? "… / " + leaf : path;
    const label = home && path ? translate("native_terminal_home") : shortened;
    this.pathLabel.textContent = label || translate("native_terminal_choose_directory");
    this.pathLabel.title = path;
    this.chooseButton.title = path || translate("native_terminal_choose_working_directory");
  }

  private async refreshRemoteTargets(): Promise<void> {
    const bridge = this.host?.bridge;
    if (!bridge?.ListRemoteTerminalTargets || !bridge.OpenRemoteTerminal || this.sessionID || this.opening || this.disposed) return;

    const revision = ++this.targetRequest;
    try {
      const targets = await bridge.ListRemoteTerminalTargets();
      if (revision !== this.targetRequest || this.disposed || this.sessionID || this.opening) return;

      const previous = this.remoteTarget;
      this.remoteTargets = new Map(targets.map(target => [target.id, target]));
      this.hostSelect.replaceChildren(new Option(translate("native_terminal_local"), ""));

      for (const target of targets) {
        const label = target.kind.toUpperCase() + " · " + target.name;
        this.hostSelect.add(new Option(target.available ? label : label + translate("native_terminal_unavailable_suffix"), target.id));
      }

      if (previous && !this.remoteTargets.has(previous.id)) {
        const missing = {...previous, available: false, scope: ""};
        this.remoteTargets.set(missing.id, missing);
        this.hostSelect.add(new Option(previous.name + translate("native_terminal_unavailable_suffix"), missing.id));
      }

      this.hostSelect.hidden = this.remoteTargets.size === 0;
      this.hostSelect.value = previous?.id || "";
      if (previous) {
        const current = this.remoteTargets.get(previous.id);
        if (current && (current.scope !== previous.scope || current.available !== previous.available || current.name !== previous.name)) {
          this.selectRemoteTarget();
        }
      }
    } catch {
      if (revision !== this.targetRequest || !this.remoteTarget) return;
      this.remoteTarget = {...this.remoteTarget, available: false, scope: ""};
      this.status(translate("native_terminal_host_refresh_failed"));
      this.updateButtons();
    }
  }

  private selectRemoteTarget(): void {
    if (this.sessionID || this.opening || this.choosing || this.closing || this.disposed) return;

    this.initialStartHandled = true;
    this.directoryRequest++;
    this.manualDirectory = false;
    this.remoteTarget = this.remoteTargets.get(this.hostSelect.value) || null;
    this.setDirectory("");

    if (!this.remoteTarget) {
      this.shellLabel.textContent = translate("native_terminal_shell");
      this.shellLabel.title = "";
      this.status(translate("native_terminal_select_a_local_directory_and_start"));
      void this.refreshDirectory();
      return;
    }

    const target = this.remoteTarget;
    const label = target.kind.toUpperCase() + " · " + target.name;
    this.shellLabel.textContent = target.kind.toUpperCase();
    this.shellLabel.title = label;
    this.setDirectory(target.directory, "", true);
    this.emptyText.textContent = target.available
      ? translate("native_terminal_select_start_to_connect_to_this_saved_host")
      : translate("native_terminal_host_unavailable");
    this.status(this.emptyText.textContent || "");
    this.updateButtons();
  }

  private async refreshDirectory(): Promise<void> {
    const bridge = this.host?.bridge;
    if (this.remoteTarget || !bridge?.TerminalStartDirectory || !bridge.OpenContextTerminal || this.manualDirectory ||
        this.sessionID || this.choosing || this.opening || this.closing || this.disposed) return;

    const revision = ++this.directoryRequest;
    const workspaceID = this.workspaceID;
    this.directoryFailed = false;
    this.setDirectory("");
    this.updateButtons();

    try {
      const path = await bridge.TerminalStartDirectory(workspaceID);
      if (revision !== this.directoryRequest || this.disposed) return;

      this.setDirectory(path);
      this.emptyText.textContent = translate("native_terminal_start_or_choose_directory");
      this.maybeStart();
    } catch {
      if (revision !== this.directoryRequest || this.disposed) return;

      this.directoryFailed = true;
      if (this.initialStartRequested) this.initialStartHandled = true;
      this.status(translate("native_terminal_directory_unavailable"));
    } finally {
      if (revision === this.directoryRequest) this.updateButtons();
    }
  }

  private async choose(): Promise<void> {
    if (!this.host || this.remoteTarget || this.sessionID || this.choosing || this.opening) return;

    this.initialStartHandled = true;
    this.choosing = true;
    const revision = ++this.directoryRequest;
    this.updateButtons();

    try {
      const directory = await this.host.bridge.PickWorkspace();

      if (directory && revision === this.directoryRequest && !this.disposed) {
        this.manualDirectory = true;
        this.setDirectory(directory);
        this.emptyText.textContent = translate("native_terminal_directory_selected_open");
        this.status(translate("native_terminal_directory_selected_select_start_when_ready"));
      }
    } catch (error) {
      if (revision === this.directoryRequest && !this.disposed) this.status(errorText(error));
    } finally {
      this.choosing = false;
      this.updateButtons();
      if (!this.directoryReady()) void this.refreshDirectory();
    }
  }

  private async open(): Promise<void> {
    if (!this.host || !this.directoryReady() || this.sessionID || this.opening || this.choosing || this.closing || this.pendingOutput > 0) return;

    const workspaceID = this.workspaceID;
    const directory = this.directory;
    const manual = this.manualDirectory;
    const remote = this.remoteTarget;
    this.initialStartHandled = true;
    this.startAttempted = true;
    this.opening = true;
    this.earlyEvents = [];
    this.earlyBytes = 0;
    this.earlyOverflow = false;

    this.updateButtons();
    this.terminal.reset();
    this.fitVisible();
    this.status(remote
      ? translate("native_terminal_connecting_to_remote_host")
      : translate("native_terminal_opening_local_terminal"));

    try {
      const bridge = this.host.bridge;
      const cols = dimension(this.terminal.cols);
      const rows = dimension(this.terminal.rows);
      let session: TerminalSession;
      if (remote) {
        if (!bridge.OpenRemoteTerminal) throw new Error(translate("native_terminal_remote_terminal_is_unavailable"));
        session = await bridge.OpenRemoteTerminal(remote.id, remote.scope, cols, rows);
      } else {
        session = !manual && bridge.OpenContextTerminal
          ? await bridge.OpenContextTerminal(workspaceID, cols, rows)
          : await bridge.OpenTerminal(directory, cols, rows);
      }

      if (this.disposed || this.earlyOverflow) {
        await this.host.bridge.CloseTerminal(session.id);
        this.status(translate("native_terminal_terminal_output_exceeded_the_startup_limit"));
        return;
      }

      this.sessionID = session.id;
      this.activeRemote = session.remote === true;
      this.hasOpened = true;
      const shell = session.shell || "Shell";
      this.shellLabel.textContent = shell;
      this.shellLabel.title = remote ? remote.kind.toUpperCase() + " · " + remote.name : shell;
      this.status(this.activeRemote
        ? translate("native_terminal_remote_started_notice")
        : translate("native_terminal_local_terminal_running"), true);
      this.setDirectory(session.cwd, workspaceID, !!remote || manual);

      for (const event of this.earlyEvents) {
        this.receiveActive(event);
      }

      this.terminal.focus();
    } catch (error) {
      this.status(errorText(error));
    } finally {
      this.opening = false;
      this.earlyEvents = [];
      this.earlyBytes = 0;
      this.updateButtons();
      this.scheduleResize();
      if (!this.sessionID && !this.manualDirectory) void this.refreshDirectory();
      if (!this.sessionID) void this.refreshRemoteTargets();
    }
  }

  private receive(event: TerminalEvent): void {
    if (this.disposed || !event || typeof event.id !== "string") return;

    if (!this.sessionID && this.opening) {
      const size = (event.data?.length ?? 0) + 128;
      this.earlyBytes += size;

      if (this.earlyBytes > MAX_PENDING_OUTPUT_BYTES) {
        this.earlyOverflow = true;
        this.earlyEvents = [];
        return;
      }

      this.earlyEvents.push(event);
      return;
    }

    this.receiveActive(event);
  }

  private receiveActive(event: TerminalEvent): void {
    if (event.id !== this.sessionID) return;

    if (event.kind === "exit") {
      this.sessionID = null;
      const exit = event.exitCode ?? "?";
      this.status(this.activeRemote
        ? translate("native_terminal_remote_ended_with_exit", { exit })
        : translate("native_terminal_terminal_ended_exit_code_exit", { exit }));
      this.activeRemote = false;
      this.updateButtons();
      if (!this.opening) {
        void this.refreshDirectory();
        void this.refreshRemoteTargets();
      }
      return;
    }

    if (event.kind !== "output" || !event.data) return;

    try {
      const output = decodeOutput(event.data);
      this.pendingOutput += output.length;

      if (this.pendingOutput > MAX_PENDING_OUTPUT_BYTES) {
        this.pendingOutput -= output.length;
        void this.close(translate("native_terminal_output_buffer_exceeded"));
        return;
      }

      this.terminal.write(output, () => {
        this.pendingOutput -= output.length;
        if (this.pendingOutput === 0) this.updateButtons();
      });
    } catch (error) {
      void this.close(errorText(error));
    }
  }

  private write(data: string): void {
    const id = this.sessionID;
    if (!this.host || !id || this.closing || this.disposed) return;

    const size = this.encoder.encode(data).length;
    if (size > MAX_INPUT_BYTES || this.pendingInput + size > MAX_PENDING_INPUT_BYTES) {
      this.status(translate("native_terminal_input_too_large_or_busy"));
      return;
    }

    this.pendingInput += size;

    this.inputTail = this.inputTail.then(async () => {
      try {
        if (this.host && this.sessionID === id && !this.closing) {
          await this.host.bridge.WriteTerminal(id, data);
        }
      } catch (error) {
        this.status(errorText(error));
      } finally {
        this.pendingInput -= size;
      }
    });
  }

  private scheduleResize(): void {
    window.clearTimeout(this.resizeTimer);

    if (!this.host || !this.sessionID || this.disposed || !this.container.clientWidth || !this.container.clientHeight) return;

    this.resizeTimer = window.setTimeout(() => void this.resize(), RESIZE_DELAY_MS);
  }

  private async resize(): Promise<void> {
    const id = this.sessionID;
    if (!this.host || !id) return;

    try {
      await this.host.bridge.ResizeTerminal(
        id,
        dimension(this.terminal.cols),
        dimension(this.terminal.rows),
      );
    } catch (error) {
      if (this.sessionID === id) {
        this.status(errorText(error));
      }
    }
  }

  private async close(message = translate("native_terminal_terminal_closed")): Promise<void> {
    const id = this.sessionID;
    if (!this.host || !id || this.closing) return;

    const wasRemote = this.activeRemote;
    this.closing = true;
    this.updateButtons();

    try {
      await this.host.bridge.CloseTerminal(id);
      this.sessionID = null;
      this.status(wasRemote
        ? message + translate("native_terminal_remote_closed_notice_suffix")
        : message);
      this.activeRemote = false;
    } catch (error) {
      this.status(errorText(error));
    } finally {
      this.closing = false;
      this.updateButtons();
      void this.refreshDirectory();
      void this.refreshRemoteTargets();
    }
  }

  private dispose(): void {
    this.disposed = true;
    this.observer.disconnect();
    this.unsubscribe?.();
    window.clearTimeout(this.resizeTimer);

    if (this.sessionID && this.host) {
      void this.host.bridge.CloseTerminal(this.sessionID).catch(() => undefined);
    }

    this.terminal.dispose();
  }
}

new TerminalView();
