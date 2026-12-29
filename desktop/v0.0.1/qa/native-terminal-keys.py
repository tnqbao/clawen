"""Type verified fixture-only terminal keystrokes through XTest into native WebKit."""
import ctypes as c
import os
import re
import subprocess
import sys
import time

phase = sys.argv[1]
shortcut_phases = ("shortcut-close", "shortcut-modal", "shortcut-terminal")
assert phase in ("ascii", "printf", "nbsp", "paste-enter", *shortcut_phases)
assert os.environ.get("DISPLAY", "").startswith(":")
assert "/clawen-nativeqa-" in os.environ.get("XAUTHORITY", "")

x11 = c.CDLL("libX11.so.6")
xtest = c.CDLL("libXtst.so.6")
x11.XOpenDisplay.restype = c.c_void_p
x11.XOpenDisplay.argtypes = [c.c_char_p]
display = x11.XOpenDisplay(None)
assert display
x11.XStringToKeysym.argtypes = [c.c_char_p]
x11.XStringToKeysym.restype = c.c_ulong
x11.XKeysymToKeycode.argtypes = [c.c_void_p, c.c_ulong]
x11.XKeysymToKeycode.restype = c.c_uint
xtest.XTestFakeKeyEvent.argtypes = [c.c_void_p, c.c_uint, c.c_int, c.c_ulong]
x11.XFlush.argtypes = [c.c_void_p]
x11.XSync.argtypes = [c.c_void_p, c.c_int]
x11.XSetInputFocus.argtypes = [c.c_void_p, c.c_ulong, c.c_int, c.c_ulong]
x11.XRaiseWindow.argtypes = [c.c_void_p, c.c_ulong]
x11.XCloseDisplay.argtypes = [c.c_void_p]
x11.XChangeKeyboardMapping.argtypes = [c.c_void_p,c.c_int,c.c_int,c.POINTER(c.c_ulong),c.c_int]

tree = subprocess.check_output(["/usr/bin/xwininfo", "-root", "-tree"], text=True)
match = re.search(r'(0x[0-9a-f]+) "Clawen \| Native QA fixture"', tree)
assert match, tree
window = int(match.group(1), 16)
x11.XRaiseWindow(display, window)
x11.XSetInputFocus(display, window, 1, 0)
x11.XSync(display, 0)
time.sleep(0.15)


def event(code, down):
    assert code
    xtest.XTestFakeKeyEvent(display, code, int(down), 0)
    x11.XFlush(display)


def code(name):
    return x11.XKeysymToKeycode(display, x11.XStringToKeysym(name.encode()))


def tap(name):
    key = code(name)
    event(key, True)
    event(key, False)
    time.sleep(.055)


def type_ascii(text):
    for char in text:
        if char == " ":
            tap("space")
        elif char == "-":
            tap("minus")
        elif char in ("_", "%") or char.isupper():
            event(code("Shift_L"), True)
            tap({"_": "minus", "%": "5"}.get(char, char.lower()))
            event(code("Shift_L"), False)
        else:
            tap(char)


def tap_nbsp():
    keycode = code("space")
    keysym = c.c_ulong(0xA0)
    # Map only our isolated Xvfb display, never the user's native keyboard.
    x11.XChangeKeyboardMapping(display, keycode, 1, c.byref(keysym), 1)
    x11.XSync(display, 0)
    time.sleep(.3)
    event(keycode, True)
    event(keycode, False)
    time.sleep(.1)


if phase in shortcut_phases:
    if phase == "shortcut-terminal":
        type_ascii("printf CLAWEN_%s KEY_OK BAD")
    event(code("Control_L"), True)
    tap("w")
    event(code("Control_L"), False)
elif phase == "ascii":
    type_ascii("ls -a")
elif phase == "printf":
    type_ascii("printf CLAWEN_%s SPACE_OK")
elif phase == "nbsp":
    type_ascii("ls")
    tap_nbsp()
    type_ascii("-a")

if phase not in ("shortcut-close", "shortcut-modal"):
    tap("Return")
x11.XCloseDisplay(display)
