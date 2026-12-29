"""Verify durable V004 fixture artifacts independently of the Wails UI."""
import json
import sqlite3
import sys
from pathlib import Path

root = Path(sys.argv[1])
assert root.parent == Path("/tmp") and root.name.startswith("clawen-nativeqa-")
assert (root / "workspace/.clawen-native-qa").is_file()
db = root / "data/clawen/sessions.sqlite3"
with sqlite3.connect(db.as_uri() + "?mode=ro", uri=True) as conn:
    assert conn.execute("PRAGMA user_version").fetchone() == (15,)
    assert conn.execute("SELECT count(*) FROM remote_sessions").fetchone() == (0,)
    sessions = conn.execute("SELECT id,provider_session_id,model,effort,status FROM sessions").fetchall()
    assert len(sessions) == 2
    by_provider = {row[1]: row for row in sessions}
    source = by_provider["550e8400-e29b-41d4-a716-446655440001"]
    branch = by_provider["550e8400-e29b-41d4-a716-446655440002"]
    for row in (source, branch):
        assert row[2:] == ("fixture-model", "high", "completed")
    def history(session):
        return conn.execute("SELECT role,content,model,effort,status FROM messages WHERE session_id=? ORDER BY sequence", (session[0],)).fetchall()
    original, copied = history(source), history(branch)
    assert len(original) == len(copied) == 6
    assert [row[1] for row in original[::2]] == ["v004-large", "v004-anchor", "v004-later"]
    assert [row[1] for row in copied[::2]] == ["v004-large", "v004-anchor", "v004-branch"]
    assert original[:4] == copied[:4] and len(original[1][1]) == 17000
    assert copied[-1][1] == "v004-branch-result"
    assert all(row[2:] == ("fixture-model", "high", "completed") for row in original + copied)

hosts = root / "data/clawen/workspace-hosts.json"
assert hosts.stat().st_mode & 0o777 == 0o600
data = json.loads(hosts.read_text())
assert data["version"] == 1 and len(data["profiles"]) == 1
profile = data["profiles"][0]
assert profile["kind"] == "ssh" and profile["name"] == "Renamed native SSH"
assert profile["host"] == "fixture.invalid" and profile["port"] == 2222 and profile["projectPath"] == "/srv/fixture"
assert not (root / "workspace/unexpected-host-probe").exists()
print("PASS native persisted SQLite v15, isolated provider sessions, exact fork transcript and local host file")
