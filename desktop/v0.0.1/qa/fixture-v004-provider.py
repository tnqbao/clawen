#!/usr/bin/python3
"""Guarded local Codex protocol fixture: no network, no provider login."""
import json
import os
import re
import sys
from pathlib import Path

cwd = Path.cwd()
match = re.fullmatch(r"(/tmp/clawen-nativeqa-[A-Za-z0-9]+)/data/clawen/personal-chat/[0-9a-f]{64}", str(cwd))
assert match, "not an isolated personal fixture path"
root = Path(match[1])
assert (root / "workspace/.clawen-native-qa").is_file()
assert os.environ["HOME"] == str(root / "home")

args = sys.argv[1:]
def option(flag):
    assert args.count(flag) == 1
    return args[args.index(flag) + 1]

assert option("--model") == "fixture-model"
assert option("--effort") == "high"
assert option("--sandbox") == "read-only"
assert option("--ask-for-approval") == "never"
assert "--json" in args and args[-1] == "-"
source = "550e8400-e29b-41d4-a716-446655440001"
branch = "550e8400-e29b-41d4-a716-446655440002"
header, separator, prompt = sys.stdin.read().partition("User request:\n")
assert separator and header.startswith("User-authored agent configuration:\n\nRole: General")
assert "Purpose: Native V004 fixture" in header
assert "do not grant additional tools or permissions" in header
resumed = "resume" in args
if prompt == "v004-large":
    assert not resumed and source not in args and branch not in args
    identity, reply, call = source, "X" * 17000, "new-large"
elif prompt == "v004-anchor":
    assert resumed and source in args and branch not in args
    identity, reply, call = source, "v004-anchor-result", "resume-anchor"
elif prompt == "v004-later":
    assert resumed and source in args and branch not in args
    identity, reply, call = source, "v004-later-result", "resume-later"
else:
    assert not resumed and source not in args and branch not in args
    caution, marker, context = prompt.partition("\n\nInherited transcript (JSON):\n")
    assert marker and "Some prior turns were omitted" in caution
    assert "No previous tool state or provider session is carried over." in caution
    transcript, marker, request = context.partition("\n\nNew user message:\n")
    assert marker and request == "v004-branch"
    assert len(transcript.encode()) <= 16 * 1024
    assert json.loads(transcript) == [{"user": "v004-anchor", "assistant": "v004-anchor-result"}]
    identity, reply, call = branch, "v004-branch-result", "new-branch-bounded"

with (root / "workspace/v004-provider-events.log").open("a") as log:
    log.write(call + "\n")
for event in [
    {"type": "thread.started", "thread_id": identity},
    {"type": "item.completed", "item": {"id": "fixture-reply", "type": "agent_message", "text": reply}},
    {"type": "turn.completed"},
]:
    print(json.dumps(event), flush=True)
