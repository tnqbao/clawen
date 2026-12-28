"""Answer the real GTK directory picker using XTest in the private Xvfb display."""
import ctypes as c
import os
import re
import subprocess
import sys
import time

workspace = sys.argv[1]
assert workspace.startswith("/tmp/clawen-nativeqa-") and workspace.endswith("/workspace")
assert os.environ.get("DISPLAY", "").startswith(":")
x11 = c.CDLL("libX11.so.6")
xtest = c.CDLL("libXtst.so.6")
x11.XOpenDisplay.restype = c.c_void_p
x11.XOpenDisplay.argtypes = [c.c_char_p]
display = x11.XOpenDisplay(None)
if not display:
    raise SystemExit("QA display unavailable")

x11.XStringToKeysym.argtypes = [c.c_char_p]
x11.XStringToKeysym.restype = c.c_ulong
x11.XKeysymToKeycode.argtypes = [c.c_void_p, c.c_ulong]
x11.XKeysymToKeycode.restype = c.c_uint
xtest.XTestFakeKeyEvent.argtypes = [c.c_void_p, c.c_uint, c.c_int, c.c_ulong]
x11.XFlush.argtypes = [c.c_void_p]
x11.XSetInputFocus.argtypes = [c.c_void_p, c.c_ulong, c.c_int, c.c_ulong]
x11.XRaiseWindow.argtypes = [c.c_void_p, c.c_ulong]
x11.XCloseDisplay.argtypes = [c.c_void_p]


def windows():
    return subprocess.check_output(["/usr/bin/xwininfo", "-root", "-tree"], text=True)


def key(name, down):
    keysym = x11.XStringToKeysym(name.encode())
    code = x11.XKeysymToKeycode(display, keysym)
    if not code:
        raise RuntimeError("No keycode: " + name)
    xtest.XTestFakeKeyEvent(display, code, int(down), 0)
    x11.XFlush(display)


def tap(name):
    key(name, True)
    key(name, False)
    time.sleep(0.035)


for _ in range(100):
    match = re.search(r'(0x[0-9a-f]+) "Choose a local workspace"', windows())
    if match:
        break
    time.sleep(0.1)
else:
    raise SystemExit("Native directory chooser not found")

window = int(match.group(1), 16)
x11.XRaiseWindow(display, window)
x11.XSetInputFocus(display, window, 1, 0)
x11.XFlush(display)
time.sleep(.35)
key("Control_L", True); tap("l"); key("Control_L", False)
time.sleep(.35)
for char in workspace:
    name = {"-": "minus", "/": "slash", "_": "underscore", ".": "period"}.get(char, char.lower())
    if char.isupper() or char == "_":
        key("Shift_L", True)
        tap(name if char != "_" else "minus")
        key("Shift_L", False)
    else:
        tap(name)
tap("Return")
time.sleep(.5)
# GTK may first navigate to the typed directory. Accept it if still open.
if "Choose a local workspace" in windows():
    tap("Return")
x11.XCloseDisplay(display)
