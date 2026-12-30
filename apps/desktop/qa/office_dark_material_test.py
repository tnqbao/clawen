"""Verify real bundled dark furniture composition, not just CSS palette."""
import functools
import http.server
import threading
import io

from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright
from office_presence_test import API, FRONTEND, Handler, roster, update, wait_for


def capture(page):
    raw = page.frame_locator("iframe").locator("#office").screenshot()
    return Image.open(io.BytesIO(raw)).convert("RGB")


def assert_no_panel_seams(im):
    assert im.size == (1100, 950), im.size
    # Adjacent samples across the former baked-image boundaries. Neither
    # a furniture silhouette nor its contact shadow reaches these points.
    for y in (52, 100, 215, 275, 365, 480, 718, 766, 925):
        left, right = im.getpixel((19, y)), im.getpixel((22, y))
        assert max(abs(a-b) for a, b in zip(left, right)) <= 4, (y, left, right)

    for y in (48, 268, 716):
        above, below = im.getpixel((45, y-2)), im.getpixel((45, y+2))
        assert max(abs(a-b) for a, b in zip(above, below)) <= 4, (y, above, below)

    # Furniture bodies remain visible; removing the entire asset would
    # satisfy the seam check but fail these coverage assertions.
    for name, bounds, minimum in (
        ("coffee", (65, 72, 288, 170), 2000),
        ("treadmill", (109, 300, 240, 395), 700),
        ("bed", (65, 553, 265, 675), 5000),
        ("restroom", (115, 780, 193, 870), 500),
    ):
        pixels = list(im.crop(bounds).getdata())
        highlights = sum(min(rgb) > 75 for rgb in pixels)
        assert highlights > minimum, (name, highlights)
        # No yellow lamp glow on the floor or large baked room walls.
        amber = sum(r-b > 35 and r-g > 10 for r,g,b in pixels)
        assert amber < len(pixels)*.05, (name,amber)


def send_theme(page, mode):
    page.evaluate("""mode => document.querySelector('iframe').contentWindow.postMessage({
      type:'clawen-shell-theme', mode, dark:mode!=='light'}, location.origin)
    """, mode)
    frame = page.frame_locator("iframe")
    expected = "light" if mode == "light" else "dark"
    frame.locator("html[data-theme="+expected+"]").wait_for(state="attached")
    if mode == "dracula":
        frame.locator("html[data-shell-theme=dracula]").wait_for(state="attached")
    page.wait_for_timeout(250)


def verify(base):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=["--no-sandbox"])
        page = browser.new_page(viewport={"width":1100,"height":950})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base + "/fixture")
        page.wait_for_function(API + "?.stats().assetsReady", timeout=90000)
        # Dense layout retains the left-column geometry used by the pixel crops.
        update(page, roster(6,status="idle",open_chats=0))
        wait_for(page, lambda s:s["deskCount"]==6)
        page.evaluate(API+".setZoom(1,550,475)")
        send_theme(page, "light")
        light = capture(page)
        send_theme(page, "dark")
        dark = capture(page)
        assert_no_panel_seams(dark)
        send_theme(page, "dracula")
        dracula = capture(page)
        assert_no_panel_seams(dracula)
        # Compare only the leisure column; pet animation may change elsewhere.
        assert ImageChops.difference(dark.crop((0,0,305,950)), dracula.crop((0,0,305,950))).getbbox() is None
        send_theme(page, "light")
        restored = capture(page)
        assert ImageChops.difference(light.crop((0,0,305,950)), restored.crop((0,0,305,950))).getbbox() is None
        assert not errors, errors
        browser.close()
    print("PASS: dark and Dracula furniture remain visible, legacy panel seams vanish, light restores pixel-identically")


if __name__ == "__main__":
    handler = functools.partial(Handler, directory=FRONTEND)
    with http.server.ThreadingHTTPServer(("127.0.0.1",0),handler) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            verify(f"http://127.0.0.1:{server.server_port}")
        finally:
            server.shutdown()
