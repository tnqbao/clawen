import type { Terminal as Xterm, ITerminalOptions, ITheme } from "@xterm/xterm";
import type { FitAddon as Fit } from "@xterm/addon-fit";
import { t } from "./i18n.js";

interface TerminalSession {
  id: string;
  cwd: string;
}

interface TerminalEvent {
  id: string;
  kind: "output" | "exit";
  data?: string;
  exitCode?: number;
}

interface NativeTerminalBridge {
  PickWorkspace(): Promise<string>;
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

function theme(dark: boolean): ITheme {
  return dark ? {
    background: "#202020", foreground: "#dededc", cursor: "#d6d6d3",
    selectionBackground: "#414141", black: "#202020", brightBlack: "#8d8d89"
  } : {
    background: "#ffffff", foreground: "#292929", cursor: "#525250",
    selectionBackground: "#e5e5e3", black: "#222222", brightBlack: "#777773",
    red: "#a1343c", green: "#357244", yellow: "#856100", blue: "#315eaa",
    magenta: "#8a4a99", cyan: "#2c7378", white: "#ededeb",
    brightRed: "#ba4047", brightGreen: "#258249", brightYellow: "#8c6d11",
    brightBlue: "#326ac4", brightMagenta: "#a05bb0", brightCyan: "#337e83", brightWhite: "#ffffff"
  };
}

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
    const options: ITerminalOptions = {
      fontFamily: "monospace",
      fontSize: 12,
      lineHeight: 1.18,
      cursorBlink: true,
      disableStdin: true,
      scrollback: 2000,
      theme: theme(false),
      linkHandler: { activate: () => undefined },
    };

    this.terminal = new webview.Terminal(options);
    this.fit = new webview.FitAddon.FitAddon();
    this.terminal.loadAddon(this.fit);
    this.terminal.open(this.container);

    this.observer = new ResizeObserver(() => this.fitVisible());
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
      this.applyDockState(event.data.dark === true, event.data.expanded === true);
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

  private applyDockState(dark: boolean, expanded: boolean): void {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    this.terminal.options.theme = theme(dark);
    this.hideButton.hidden = false;
    this.expandButton.hidden = false;
    const label = expanded ? t("Restore terminal size", "Thu nhỏ terminal") : t("Expand terminal", "Mở rộng terminal");
    this.expandButton.title = label;
    this.expandButton.setAttribute("aria-label", label);
    this.expandButton.setAttribute("aria-pressed", String(expanded));
  }

  private status(text: string): void {
    this.statusLabel.textContent = text;
    this.statusLabel.title = text;
  }

  private updateButtons(): void {
    const busy = this.choosing || this.opening || this.closing;
    const active = this.sessionID !== null;
    this.chooseButton.disabled = !this.host || busy || active;
    this.openButton.disabled = !this.host || !this.directory || busy || active || this.pendingOutput > 0;
    this.closeButton.disabled = busy || !active;
    this.openButton.hidden = active;
    this.closeButton.hidden = !active;
    this.clearButton.disabled = busy || !active;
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

  private async choose(): Promise<void> {
    if (!this.host || this.sessionID || this.choosing || this.opening) return;

    this.choosing = true;
    this.updateButtons();

    try {
      const directory = await this.host.bridge.PickWorkspace();

      if (directory && !this.disposed) {
        this.directory = directory;
        this.pathLabel.textContent = directory;
        this.pathLabel.title = directory;
        this.chooseButton.title = directory;
        this.emptyText.textContent = t("Directory selected. Select Open to start the session.", "Workspace đã chọn. Nhấn Mở để bắt đầu phiên.");
        this.status(t("Directory selected. Select Open to start the terminal.", "Workspace đã chọn. Nhấn Mở terminal để bắt đầu."));
      }
    } catch (error) {
      this.status(errorText(error));
    } finally {
      this.choosing = false;
      this.updateButtons();
    }
  }

  private async open(): Promise<void> {
    if (!this.host || !this.directory || this.sessionID || this.opening || this.pendingOutput > 0) return;

    this.opening = true;
    this.earlyEvents = [];
    this.earlyBytes = 0;
    this.earlyOverflow = false;

    this.updateButtons();
    this.terminal.reset();
    this.fitVisible();
    this.status(t("Opening local terminal…", "Đang mở terminal cục bộ…"));

    try {
      const session = await this.host.bridge.OpenTerminal(
        this.directory,
        dimension(this.terminal.cols),
        dimension(this.terminal.rows),
      );

      if (this.disposed || this.earlyOverflow) {
        await this.host.bridge.CloseTerminal(session.id);
        this.status(t("Terminal output exceeded the startup limit.", "Đầu ra terminal vượt giới hạn lúc khởi động."));
        return;
      }

      this.sessionID = session.id;
      this.status(t("Local terminal · commands you enter", "Terminal cục bộ · lệnh do bạn nhập"));
      this.pathLabel.textContent = session.cwd;
      this.pathLabel.title = session.cwd;
      this.chooseButton.title = session.cwd;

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
