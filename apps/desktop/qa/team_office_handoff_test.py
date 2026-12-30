"""Real Office renderer consumes committed task snapshots, never demo timers."""
import functools
import http.server
import threading

from playwright.sync_api import sync_playwright

from office_presence_test import API, FRONTEND, Handler, roster, snapshot, update, wait_for, agent


def task(status, attempt="", id="task-a", worker="agent-1"):
    return {"id": id, "runId": "team", "leadId": "agent-0", "workerId": worker,
            "status": status, "attemptId": attempt}


def event(sequence, kind, status, attempt="", id="task-a"):
    return {"sequence": sequence, "runId": "team", "taskId": id, "attemptId": attempt,
            "kind": kind, "status": status}


def state(page, sequence, tasks, events=(), reconcile=False):
    page.evaluate("(detail)=>document.querySelector('iframe').contentWindow.postMessage("
                  "{type:'clawen-team-state',...detail},location.origin)",
                  {"team": {"sequence": sequence, "tasks": tasks, "events": list(events)}, "reconcile": reconcile})


def transfer(page):
    return page.evaluate(API + ".getTransfer()")


def wait_transfer(page, condition):
    page.wait_for_function("() => {const s=" + API + ".getTransfer();return s&&(" + condition + ")}",
                           timeout=75000)
    return transfer(page)


def visibility(page, value):
    page.evaluate("(visible)=>document.querySelector('iframe').contentWindow.postMessage("
                  "{type:'clawen-office-visibility', visible},location.origin)", value)


def verify(base):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=["--no-sandbox", "--renderer-process-limit=2"])
        page = browser.new_page(viewport={"width": 1100, "height": 950})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(base + "/fixture")
        page.wait_for_function(API + "?.stats().assetsReady", timeout=90000)

        # A durable baseline makes task participants present even with no
        # ordinary chat tabs; it must never replay the old handoff event.
        state(page, 1, [task("queued")], [event(1, "task-queued", "queued")])
        update(page, roster(3, status="idle", open_chats=0))
        baseline, _ = wait_for(page, lambda s: s["deskCount"] == 3 and
                               all(agent(s, f"agent-{i}")["mode"] == "seatedIdle" for i in (0, 1)))
        assert agent(baseline, "agent-1")["desired"] == "ready"
        assert agent(baseline, "agent-1")["screenKey"] is None
        lead = agent(baseline, "agent-0")
        assert lead["desired"] == "coordinating" and lead["screenKey"] == "team-progress"
        assert lead["status"] != "running" and lead["coordination"]["pending"] == 1
        assert not any(v["id"] == "agent-0" for v in baseline["screens"])
        assert transfer(page) is None
        assert page.evaluate(API + ".startTransfer('dispatch','agent-0','agent-1')") is False

        # Two committed live dispatches share one sender. The second queued
        # cue is cancelled while the first travels and may not play.
        state(page, 3, [task("queued"), task("queued", id="task-b", worker="agent-2")],
              [event(2, "task-retried", "queued"), event(3, "task-queued", "queued", id="task-b")])
        first = wait_transfer(page, "s.cue?.sequence===2 && s.phase==='approach'")
        assert first["source"] == "agent-0" and first["receiver"] == "agent-1"
        state(page, 4, [task("queued"), task("cancelled", id="task-b", worker="agent-2")],
              [event(4, "task-cancelled", "cancelled", id="task-b")])
        hold = wait_transfer(page, "s.cue?.sequence===2 && s.phase==='exchange'")
        receiver = agent(snapshot(page), "agent-1")
        assert receiver["mode"] == "receiveDocumentSeated" and receiver["desk"] == receiver["home"]
        page.wait_for_timeout(400)
        check = agent(snapshot(page), "agent-1")
        assert (check["x"], check["y"], check["desk"]) == (receiver["x"], receiver["y"], receiver["desk"])
        wait_transfer(page, "s.cue?.sequence===2 && s.phase==='complete'")
        assert snapshot(page)["team"]["pending"] == []
        assert page.evaluate(API + ".getAssignments()") == []
        assert page.evaluate(API + ".getAutoReport()") is None

        # Only the real run transition activates the work screen. A failed
        # attempt then produces a correctly directed, failure-labelled report.
        state(page, 5, [task("running", "attempt-a")],
              [event(5, "attempt-started", "running", "attempt-a")])
        running, _ = wait_for(page, lambda s: agent(s, "agent-1")["mode"] == "typing"
                              and agent(s,"agent-1")["screenKey"] == "work-main"
                              and agent(s,"agent-0")["mode"] == "seatedIdle")
        assert agent(running, "agent-1")["status"] == "running"
        lead = agent(running, "agent-0")
        assert lead["desired"] == "coordinating" and lead["screenKey"] == "team-progress"
        assert lead["coordination"]["running"] == 1 and not lead["standby"]
        assert not any(v["id"] == "agent-0" for v in running["screens"])
        page.wait_for_function("document.querySelector('iframe').contentDocument.querySelector('#compactOfficeCount').textContent.includes('1 coordinating')")
        assert transfer(page)["cue"]["sequence"] == 2
        state(page, 6, [task("failed", "attempt-a")],
              [event(6, "attempt-finished", "failed", "attempt-a")])
        report = wait_transfer(page, "s.cue?.sequence===6 && s.phase==='exchange'")
        assert report["cue"]["outcome"] == "failed"
        assert report["source"] == "agent-1" and report["receiver"] == "agent-0"
        assert agent(snapshot(page), "agent-0")["mode"] == "receiveDocumentSeated"

        # Hiding clears choreography, while snapshots and statuses continue
        # advancing. A reconnect must not replay the hidden event or old one.
        visibility(page, False)
        wait_transfer(page, "s.cue?.sequence===6 && s.phase==='cancelled'")
        state(page, 7, [task("queued", "attempt-a")], [event(7, "task-retried", "queued")])
        page.wait_for_function(API + ".getPresence().team.sequence===7")
        assert snapshot(page)["team"]["pending"] == []
        visibility(page, True)
        state(page, 7, [task("queued", "attempt-a")], [event(7, "task-retried", "queued")], reconcile=True)
        page.wait_for_timeout(500)
        assert transfer(page)["phase"] == "cancelled" and transfer(page)["cue"]["sequence"] == 6
        assert not errors, errors
        browser.close()
        print("PASS actual Office handoff, seated recipient, active work screen, failed report, cancellation and redock replay", flush=True)


def main():
    handler = functools.partial(Handler, directory=FRONTEND)
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            verify(f"http://127.0.0.1:{server.server_port}")
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
