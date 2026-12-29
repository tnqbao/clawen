import type { Terminal as Xterm, ITerminalOptions } from "@xterm/xterm";
import type { FitAddon as Fit } from "@xterm/addon-fit";
import { t } from "./i18n.js";
import { activeTheme, applyTheme, parseTheme, readTheme, type Theme } from "./theme.js";
import { terminalTheme } from "./terminal-theme.js";

interface TerminalSession {
  id: string;
  cwd: string;
  shell?: string;
}

interface TerminalEvent {
  id: string;
  kind: "output" | "exit";
  data?: string;
  exitCode?: number;
}

interface NativeTerminalBridge {
  PickWorkspace(): Promise<string>;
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
      this.dockVisible = event.data.visible === true;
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
    } else {
      this.emptyTitle.textContent = t("Local terminal", "Terminal cục bộ");
      this.emptyText.textContent = t("Open Clawen desktop to use the terminal.", "Mở Clawen desktop để sử dụng terminal.");
      this.status(t("The terminal is available only in the Clawen desktop app.", "Terminal chỉ khả dụng trong ứng dụng desktop Clawen."));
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
    const label = expanded ? t("Restore terminal size", "Thu nhỏ terminal") : t("Expand terminal", "Mở rộng terminal");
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
    this.chooseButton.disabled = !this.host || busy || active;
    this.openButton.disabled = !this.host || !this.directoryReady() || busy || active || this.pendingOutput > 0;
    this.closeButton.disabled = busy || !active;
    const canResolve = !!this.host?.bridge.TerminalStartDirectory && !!this.host.bridge.OpenContextTerminal;
    const awaitingInitialStart = canResolve && this.initialStartRequested && !this.initialStartHandled;
    this.openButton.hidden = active || this.opening || awaitingInitialStart || !this.host;
    this.closeButton.hidden = !active;
    this.clearButton.hidden = !active;
    this.clearButton.disabled = busy || !active;
    const openLabel = this.startAttempted ? t("Restart shell", "Mở lại shell") : t("Start shell", "Mở shell");
    this.openButton.title = openLabel;
    this.openButton.setAttribute("aria-label", openLabel);
    this.openLabel.textContent = this.startAttempted ? t("Restart", "Mở lại") : t("Start", "Mở");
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
    if (!this.initialStartRequested || this.initialStartHandled || !this.dockVisible ||
        !this.host?.bridge.TerminalStartDirectory || !this.host.bridge.OpenContextTerminal ||
        !this.directoryReady() || this.opening || this.choosing || this.closing || this.sessionID || this.disposed ||
        !this.container.clientWidth || !this.container.clientHeight) return;

    this.initialStartHandled = true;
    void this.open();
  }

  private directoryReady(): boolean {
    return !!this.directory && this.directoryWorkspaceID === this.workspaceID;
  }

  private setWorkspace(workspaceID: string): void {
    if (this.workspaceID === workspaceID) return;

    this.workspaceID = workspaceID;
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
    const label = home && path ? t("Home", "Thư mục cá nhân") : shortened;
    this.pathLabel.textContent = label || t("Choose directory", "Chọn thư mục");
    this.pathLabel.title = path;
    this.chooseButton.title = path || t("Choose working directory", "Chọn thư mục làm việc");
  }

  private async refreshDirectory(): Promise<void> {
    const bridge = this.host?.bridge;
    if (!bridge?.TerminalStartDirectory || !bridge.OpenContextTerminal || this.manualDirectory ||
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
      this.emptyText.textContent = t("Start a shell in this directory, or choose another.",
        "Mở shell tại thư mục này, hoặc chọn thư mục khác.");
      this.maybeStart();
    } catch {
      if (revision !== this.directoryRequest || this.disposed) return;

      this.directoryFailed = true;
      if (this.initialStartRequested) this.initialStartHandled = true;
      this.status(t("This directory is unavailable. Choose another folder.",
        "Không tìm thấy thư mục này. Hãy chọn thư mục khác."));
    } finally {
      if (revision === this.directoryRequest) this.updateButtons();
    }
  }

  private async choose(): Promise<void> {
    if (!this.host || this.sessionID || this.choosing || this.opening) return;

    this.initialStartHandled = true;
    this.choosing = true;
    const revision = ++this.directoryRequest;
    this.updateButtons();

    try {
      const directory = await this.host.bridge.PickWorkspace();

      if (directory && revision === this.directoryRequest && !this.disposed) {
        this.manualDirectory = true;
        this.setDirectory(directory);
        this.emptyText.textContent = t("Directory selected. Select Start to open the shell.", "Workspace đã chọn. Nhấn Mở để bắt đầu phiên.");
        this.status(t("Directory selected. Select Start when ready.", "Workspace đã chọn. Nhấn Mở terminal để bắt đầu."));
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
    this.initialStartHandled = true;
    this.startAttempted = true;
    this.opening = true;
    this.earlyEvents = [];
    this.earlyBytes = 0;
    this.earlyOverflow = false;

    this.updateButtons();
    this.terminal.reset();
    this.fitVisible();
    this.status(t("Opening local terminal…", "Đang mở terminal cục bộ…"));

    try {
      const bridge = this.host.bridge;
      const cols = dimension(this.terminal.cols);
      const rows = dimension(this.terminal.rows);
      const session = !manual && bridge.OpenContextTerminal
        ? await bridge.OpenContextTerminal(workspaceID, cols, rows)
        : await bridge.OpenTerminal(directory, cols, rows);

      if (this.disposed || this.earlyOverflow) {
        await this.host.bridge.CloseTerminal(session.id);
        this.status(t("Terminal output exceeded the startup limit.", "Đầu ra terminal vượt giới hạn lúc khởi động."));
        return;
      }

      this.sessionID = session.id;
      this.hasOpened = true;
      const shell = session.shell || "Shell";
      this.shellLabel.textContent = shell;
      this.shellLabel.title = shell;
      this.status(t("Local terminal running.", "Terminal cục bộ đang chạy."), true);
      this.setDirectory(session.cwd, workspaceID, manual);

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
      this.status(t(`Terminal ended (exit code ${event.exitCode ?? "?"}).`, `Terminal đã kết thúc (mã ${event.exitCode ?? "?"}).`));
      this.updateButtons();
      if (!this.opening) void this.refreshDirectory();
      return;
    }

    if (event.kind !== "output" || !event.data) return;

    try {
      const output = decodeOutput(event.data);
      this.pendingOutput += output.length;

      if (this.pendingOutput > MAX_PENDING_OUTPUT_BYTES) {
        this.pendingOutput -= output.length;
        void this.close(t("Terminal closed because output exceeded the buffer limit.", "Đã đóng terminal vì đầu ra quá nhanh."));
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
      this.status(t("Input is too large or the terminal is busy. Try smaller chunks.", "Dữ liệu nhập quá lớn hoặc terminal đang bận. Thử lại từng phần nhỏ."));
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

  private async close(message = t("Terminal closed.", "Terminal đã đóng.")): Promise<void> {
    const id = this.sessionID;
    if (!this.host || !id || this.closing) return;

    this.closing = true;
    this.updateButtons();

    try {
      await this.host.bridge.CloseTerminal(id);
      this.sessionID = null;
      this.status(message);
    } catch (error) {
      this.status(errorText(error));
    } finally {
      this.closing = false;
      this.updateButtons();
      void this.refreshDirectory();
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
