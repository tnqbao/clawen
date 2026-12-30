"""Explicit task-runtime fixture: lifecycle, approvals, navigation, locale, responsive UI."""
import functools
import http.server
import threading

from playwright.sync_api import sync_playwright, expect

from runtime_chat_test import ROOT, FIXTURE, Handler

TEAM_FIXTURE = (ROOT / "qa" / "team-task-fixture.js").read_text()


def setup(browser, url, width, enabled=True, locale="en", edits=False):
    page = browser.new_page(viewport={"width": width, "height": 860})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script(
        "localStorage.setItem('clawen.ui.language.v1','" + locale + "');"
        "window.addEventListener('clawen:runtime-ready', e => window.__ready=e.detail);"
        "window.__teamOffice=[];window.addEventListener('clawen:team-office-state',e=>window.__teamOffice.push(e.detail));"
        + FIXTURE + ('window.__teamEditSupported=true;' if edits else '') + (TEAM_FIXTURE if enabled else "")
    )
    page.goto(url, wait_until="domcontentloaded")
    page.wait_for_function("window.__ready?.ready")
    if page.locator("#onboardingDialog[open]").is_visible():
        page.locator("#onboardingSkip").click()
    return page, errors


def start_plan(page):
    page.locator("#teamWorkspace").select_option("fixture-workspace")
    page.locator("#teamLeadAgent").select_option("black")
    expect(page.locator(".team-worker input[value='black']")).to_be_disabled()
    expect(page.locator(".team-worker input[value='cat6']")).to_be_disabled()
    page.locator(".team-worker input[value='orange']").check()
    page.locator(".team-worker input[value='cat4']").check()
    page.locator("#teamGoal").fill("Review the project's tests and docs")
    page.locator("#teamRequestPlan").click()
    expect(page.locator("#teamTasksPage")).to_contain_text("Workers have not started")
    assert page.evaluate("window.__teamFixture.calls.worker") == 0
    page.evaluate("window.__teamFixture.finishPlan()")
    expect(page.get_by_role("button", name="Approve & run")).to_be_visible(timeout=10000)


def run():
    server = http.server.HTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=ROOT / "frontend"))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}/"

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-gpu", "--renderer-process-limit=1"])
            page, errors = setup(browser, url, 1440, enabled=False)
            expect(page.locator("#railTasks")).to_have_count(0)
            assert not errors, errors
            page.close()

            page, errors = setup(browser, url, 1440, edits=True)
            page.locator("#railTasks").click()
            expect(page.locator("#teamTasksPage")).to_be_visible()
            expect(page.locator("#paneWorkspace")).not_to_be_visible()
            expect(page.locator("#teamRequestPlan")).to_be_disabled()
            start_plan(page)
            assert page.evaluate("window.__teamFixture.calls.worker") == 0
            assert page.locator("#injected-team").count() == 0
            page.get_by_role("button", name="Reject plan").click()
            expect(page.locator(".team-run-header .team-status")).to_have_text("Rejected")
            assert page.evaluate("window.__teamFixture.calls.worker") == 0

            page.locator("#teamNewRun").click()
            start_plan(page)
            page.get_by_role("button", name="Approve & run").click()
            expect(page.locator(".team-task").first.locator(".team-status")).to_have_text("Running")
            expect(page.locator(".team-task").nth(1).locator(".team-status")).to_have_text("Queued")
            # The fixture emits approval immediately, queues task notifications
            # 120ms later, but has already committed all of them to the durable suffix.
            page.wait_for_function("""()=>window.__teamOffice.some(state=>{
                const kinds=state.events.map(event=>event.kind);
                return kinds.includes('run-approved')&&kinds.includes('task-queued')&&kinds.includes('attempt-started');
            })""")
            assert page.evaluate("""()=>window.__teamOffice.every(state=>{
                const sequences=state.events.map(event=>event.sequence);
                return sequences.length===new Set(sequences).size&&sequences.every((value,index)=>index===0||sequences[index-1]<value);
            })""")
            expect(page.locator(".team-task").first).to_contain_text("Read-only")
            page.get_by_role("button", name="Stop task").first.click()
            expect(page.locator(".team-task").first.locator(".team-status")).to_have_text("Cancelled")
            page.get_by_role("button", name="Retry task").first.click()
            expect(page.locator(".team-task").first).to_contain_text("Attempt 2")
            expect(page.locator(".team-task").first.locator(".team-status")).to_have_text("Running")

            run_id = page.locator(".team-run-entry[aria-current=true]").get_attribute("data-team-run")
            # Navigate to the actual persisted worker session, no fresh send.
            page.get_by_role("button", name="Open conversation").first.click()
            expect(page.locator("#teamTasksPage")).not_to_be_visible()
            expect(page.locator("#paneWorkspace")).to_be_visible()
            expect(page.locator(".team-managed [data-part=draft]")).to_be_disabled()
            expect(page.locator(".team-managed [data-part=cancel]")).not_to_be_visible()
            page.evaluate("(id)=>window.__teamFixture.finishTask(id)", run_id)
            page.wait_for_function("""id=>window.__teamOffice.at(-1)?.tasks.find(task=>task.runId===id&&task.status==='completed')""", arg=run_id)
            assert page.evaluate("""()=>window.__teamOffice.every(state=>state.tasks.every(task=>Object.keys(task).sort().join()===
                'attemptId,id,leadId,runId,status,workerId'))""")
            assert page.evaluate("window.__teamOffice.every(state=>state.events.every(event=>!('ignoredRawGoal' in event)))")
            assert page.locator("#injected-team-result").count() == 0

            page.locator("#railTasks").click()
            expect(page.locator(".team-task").nth(1).locator(".team-status")).to_have_text("Running")
            edit = page.locator(".team-task").first.locator(".team-edit-form")
            edit.locator("summary").click()
            edit.get_by_role("textbox", name="Relative file path").fill("docs/readme.md")
            edit.get_by_role("textbox", name="Replacement").fill("New content <script id='injected-edit'>unsafe</script>")
            edit.get_by_role("button", name="Add file").click()
            edit.get_by_role("textbox", name="Relative file path").last.fill("docs/note.txt")
            edit.get_by_role("textbox", name="Replacement").last.fill("Second file\n")
            edit.get_by_role("button", name="Create review").click()
            expect(page.get_by_role("button", name="Review changes")).to_be_visible()
            expect(page.get_by_role("button", name="Apply approved edits")).to_have_count(0)
            assert page.evaluate("window.__teamFixture.calls.apply") == 0
            page.get_by_role("button", name="Review changes").click()
            expect(page.locator(".team-edit-review")).to_contain_text("Old contents")
            expect(page.locator(".team-edit-review")).to_contain_text("New content <script")
            assert page.locator("#injected-edit").count() == 0
            for mode in ("light", "dark", "dracula"):
                page.evaluate("mode=>document.documentElement.dataset.theme=mode", mode)
                page.set_viewport_size({"width":570,"height":860})
                review = page.locator(".team-edit-review")
                assert review.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
                review.screenshot(path=str(ROOT / "qa" / f"clawen-multi-review-{mode}-narrow.png"))
                page.set_viewport_size({"width":1440,"height":860})
            expect(page.locator(".team-edit-review")).to_contain_text("2 changed files")
            expect(page.locator(".team-diff-file")).to_have_count(2)
            expect(page.get_by_role("button", name="Approve changes")).to_be_disabled()
            page.get_by_role("checkbox", name="I reviewed all changed files and the project scope.").check()
            page.get_by_role("button", name="Approve changes").click()
            expect(page.get_by_role("button", name="Apply approved edits")).to_be_visible()
            assert page.evaluate("window.__teamFixture.calls.apply") == 0
            page.get_by_role("button", name="Apply approved edits").click()
            expect(page.locator(".team-approval-row")).to_contain_text("Applied")
            assert page.evaluate("window.__teamFixture.calls.apply") == 1
            # Full reviewed scope remains explicit; rejection/revocation never writes.
            def create_change(path, replacement):
                form = page.locator(".team-task").first.locator(".team-edit-form")
                form.locator("summary").click()
                form.get_by_role("textbox", name="Relative file path").fill(path)
                form.get_by_role("textbox", name="Replacement").fill(replacement)
                form.get_by_role("button", name="Create review").click()
                return page.locator(".team-approval-row").last

            row = create_change("docs/reject.md", "Rejected replacement")
            row.get_by_role("button", name="Review changes").click()
            row.get_by_role("button", name="Reject changes").click()
            expect(row).to_contain_text("Rejected")
            assert page.evaluate("window.__teamFixture.calls.apply") == 1

            row = create_change("docs/cancel.md", "Cancelled replacement")
            row.get_by_role("button", name="Review changes").click()
            row.get_by_role("checkbox").check()
            row.get_by_role("button", name="Approve changes").click()
            row.get_by_role("button", name="Cancel approval").click()
            expect(row).to_contain_text("Revoked")
            assert page.evaluate("window.__teamFixture.calls.apply") == 1

            row = create_change("docs/conflict.md", "Conflicting replacement")
            row.get_by_role("button", name="Review changes").click()
            row.get_by_role("checkbox").check()
            row.get_by_role("button", name="Approve changes").click()
            page.evaluate("window.__teamEditConflict=true")
            row.get_by_role("button", name="Apply approved edits").click()
            expect(row).to_contain_text("Apply was not confirmed.")
            expect(row.get_by_role("button", name="Apply approved edits")).to_have_count(0)
            assert page.evaluate("window.__teamFixture.calls.apply") == 1
            row.get_by_role("button", name="Cancel approval").click()
            expect(row).to_contain_text("Revoked")
            page.evaluate("window.__teamEditConflict=false")

            row = create_change("docs/stale.md", "Stale scope")
            page.evaluate("window.__teamEditMismatch=true")
            row.get_by_role("button", name="Review changes").click()
            expect(page.locator(".team-notice")).to_contain_text("does not match")
            expect(row.get_by_role("button", name="Approve changes")).to_have_count(0)
            page.evaluate("window.__teamEditMismatch=false")
            row.get_by_role("button", name="Review changes").click()
            row.get_by_role("button", name="Reject changes").click()
            expect(row).to_contain_text("Rejected")

            page.evaluate("window.__teamEditExpired=true")
            row = create_change("docs/expired.md", "Expired change")
            expect(row).to_contain_text("review has expired")
            expect(row.get_by_role("button", name="Review changes")).to_have_count(0)
            assert page.evaluate("window.__teamFixture.calls.apply") == 1
            page.evaluate("window.__teamEditExpired=false")

            count = page.locator(".team-approval-row").count()
            create_change("docs/no-op.md", "Old contents")
            expect(page.locator(".team-notice")).to_contain_text("No changes")
            assert page.locator(".team-approval-row").count() == count
            expect(page.locator(".team-task").first.locator(".team-edit-form").get_by_role("textbox", name="Replacement")).to_have_value("Old contents")
            page.evaluate("(id)=>window.__teamFixture.finishTask(id)", run_id)
            expect(page.get_by_role("button", name="Generate report")).to_be_visible()
            page.get_by_role("button", name="Generate report").click()
            expect(page.get_by_role("button", name="Report conversation")).to_be_visible()
            assert page.evaluate("window.__teamFixture.calls.report") == 1
            assert page.evaluate("window.__teamFixture.calls.approve") == 1

            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            page.locator("#railTasks").click()
            expect(page.locator(".team-run-entry").first).to_contain_text("Completed")
            assert page.evaluate("window.__teamFixture.calls.worker") == 3
            assert not errors, errors
            page.close()

            page, errors = setup(browser, url, 390, locale="vi")
            expect(page.locator("#railTasks")).to_have_attribute("aria-label", "Tác vụ nhóm")
            page.locator("#railTasks").click()
            expect(page.locator("#teamTasksPage")).to_be_visible()
            expect(page.locator("#teamRequestPlan")).to_have_text("Yêu cầu kế hoạch")
            for mode in ("light", "dark", "dracula"):
                page.evaluate("mode=>document.documentElement.dataset.theme=mode", mode)
                assert page.evaluate("""()=>{const p=document.querySelector('#teamTasksPage');return p.scrollWidth<=p.clientWidth;}""")
            assert not errors, errors
            page.close()
            browser.close()
        print("PASS Team Tasks feature detection, proposal/reject/approve, stop/retry, real session link, hidden event projection, persisted reload, Vietnamese + themes + mobile")
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    run()
