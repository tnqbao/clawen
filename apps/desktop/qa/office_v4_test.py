"""Regression test for approved V4 furniture using the bundled asset-demo mode.

Serve the same actual bundled office locally, without a parent runtime roster.
Run after building the TypeScript frontend.
"""
from pathlib import Path
import functools
import http.server
import json
import threading
import time

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
FRONTEND = ROOT / "frontend"
OFFICE = FRONTEND / "office"
API = "window.clawenDemo"
EXPECTED_CASES = ["pc_boss", "pc", "pc_compact", "pc", "pc_boss", "pc_compact"]

WORKSTATION_PROPS = [
    "desk", "desk_boss", "chair", "chair_boss", "ergonomic_chair",
    "shadow", "shadow_boss", "screen", "pc", "pc_boss", "pc_compact",
]

REMOVED_PROPS = [
    "props/wide_monitor.webp", "props/screen_on.webp", "props/screen_img.webp",
    "extra/wide_monitor_dark.webp", "extra/plaza-common-base.webp",
    "extra/plaza-common-chair.webp", "extra/plaza-marvis-base.webp",
    "extra/plaza-marvis-chair.webp", "props/exit_door.webp",
    "extra/exit_door_dark.webp",
]


def verify_runtime_files():
    for name in WORKSTATION_PROPS:
        assert (OFFICE / "props" / f"{name}.webp").is_file(), name
        assert (OFFICE / "extra" / f"{name}_dark.webp").is_file(), name
    for relative in REMOVED_PROPS:
        assert not (OFFICE / relative).exists(), relative

    manifest = json.loads((OFFICE / "cats" / "manifest.json").read_text())
    assert len(manifest["clips"]) == 51
    assert "typing" in manifest["clips"]
    assert "leaving" in manifest["clips"]
    assert "returning" in manifest["clips"]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def wait_for_mode(page, agent_id, mode, timeout=25):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        actor = page.evaluate(
            API + f".getState().find(actor => actor.id === '{agent_id}')"
        )
        if actor["mode"] == mode:
            return actor
        page.wait_for_timeout(80)
    raise AssertionError(f"{agent_id} did not reach {mode}")


def verify_geometry(page):
    layouts = page.evaluate(API + ".desks.map(desk => ({...desk, layout: " + API + ".stationLayout(desk.id)}))")
    assert [desk["layout"]["pcName"] for desk in layouts] == EXPECTED_CASES

    for desk in layouts:
        geometry = desk["layout"]
        assert abs(geometry["keyboard"]["y"] - desk["y"]) < 0.01
        assert abs(geometry["keyboard"]["x"] - desk["x"]) < 6
        assert geometry["mon"]["x"] + geometry["mon"]["w"] < geometry["pc"]["x"]
        assert geometry["pc"]["x"] + geometry["pc"]["w"] < geometry["desk"]["x"] + geometry["desk"]["w"]
        assert geometry["display"]["x"] > geometry["mon"]["x"]
        assert geometry["display"]["y"] > geometry["mon"]["y"]

    return layouts


def verify_browser(base):
    errors = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1440, "height": 850})
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("response", lambda response: errors.append(str(response.status) + " " + response.url) if response.status >= 400 else None)
        page.goto(base, wait_until="domcontentloaded")
        page.wait_for_function(API + "?.stats().assetsReady", timeout=90000)
        assert page.evaluate(API + ".stats().originalStationSet") == "clawen-photo-v4"
        layouts = verify_geometry(page)
        assert page.evaluate(API + ".getState().every(actor => actor.mode === 'typing')")
        # Native device pixels, rather than unconditional 2x supersampling.
        # The backing store stays inside the render budget even at high DPI.
        raster = page.evaluate("""() => {
            const canvas = document.querySelector('#office');
            const rect = canvas.getBoundingClientRect();
            return {ratio: canvas.width / rect.width, pixels: canvas.width * canvas.height};
        }""")
        assert .95 <= raster["ratio"] <= 1.01, raster
        assert raster["pixels"] <= 1_510_000, raster

        hidpi = browser.new_page(viewport={"width": 1440, "height": 850}, device_scale_factor=2)
        hidpi.goto(base, wait_until="domcontentloaded")
        hidpi.wait_for_function(API + "?.stats().assetsReady", timeout=90000)
        raster = hidpi.evaluate("""() => {
            const canvas = document.querySelector('#office');
            const rect = canvas.getBoundingClientRect();
            return {ratio: canvas.width / rect.width, pixels: canvas.width * canvas.height};
        }""")
        assert 1 <= raster["ratio"] <= 1.51, raster
        assert raster["pixels"] <= 1_510_000, raster
        hidpi.close()

        # The native office's existing actions still work with every new prop.
        page.evaluate(API + ".setTheme(true)")
        assert page.evaluate(API + ".stats().dark")
        page.evaluate(API + ".setTheme(false)")
        for scene in ["project", "plaza", "office"]:
            page.evaluate(API + f".setScene('{scene}')")
            assert page.evaluate(API + ".stats().scene") == scene

        page.evaluate(API + ".select('cat6')")
        page.evaluate(API + ".startLeaving()")
        leaving = wait_for_mode(page, "cat6", "leaving")
        assert leaving["x"] >= 1067.5 and abs(leaving["y"] - 900) < 1
        offstage = wait_for_mode(page, "cat6", "offstage", timeout=8)
        assert offstage["x"] >= leaving["x"]
        page.evaluate(API + ".startReturning()")
        returned = wait_for_mode(page, "cat6", "typing")
        assert returned["desk"] == 5

        # The old public door artwork is not loaded by the embedded native UI.
        assert page.evaluate("""() => !window.performance.getEntriesByType('resource').some(entry => entry.name.includes('exit_door'))""")
        assert not errors, errors
        browser.close()

    print(f"PASS: {len(layouts)} V4 stations, 51 clips, bounded raster, HiDPI, themes, scenes and direct edge return")


def main():
    verify_runtime_files()
    handler = functools.partial(QuietHandler, directory=FRONTEND)
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            verify_browser(f"http://127.0.0.1:{server.server_port}/office/index.html")
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
