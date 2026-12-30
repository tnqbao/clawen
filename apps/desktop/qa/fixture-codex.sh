#!/bin/bash
# Local-only CLI protocol fixture. No network or external provider calls.
set -euo pipefail
# Allow only the isolated fixture's explicitly chosen directory or its
# app-managed personal agent workspace; never an arbitrary real project.
[[ "$PWD" =~ ^(/tmp/clawen-nativeqa-[[:alnum:]]+)/(workspace|data/clawen/personal-chat/[0-9a-f]{64})$ ]] || exit 91
fixture_root="${BASH_REMATCH[1]}"
[[ -f "$fixture_root/workspace/.clawen-native-qa" ]] || exit 90
fixture_log="$fixture_root/workspace"
[[ "$*" == *"--json"* ]] || exit 92
session=550e8400-e29b-41d4-a716-446655440000
prompt="$(/bin/cat)"
# Assert the fixture's role, skills, permission disclaimer and purpose without
# coupling the protocol fixture to skill description wording. Exact prompt
# composition is covered by the configured-prompt unit tests.
context_prefix=$'User-authored agent configuration:\n\nRole: General\n\n'
context_suffix=$'\n\nRole and skills are guidance only; they do not grant additional tools or permissions.\n\nPurpose: Planner\n\nUser request:\n'
skills_pattern=$'^Skill — Research: [^\n]+\n\nSkill — Analysis: [^\n]+\n\nSkill — Documentation: [^\n]+$'
[[ "$prompt" == "$context_prefix"*"$context_suffix"* ]] || exit 96
context="${prompt#"$context_prefix"}"
skills="${context%%"$context_suffix"*}"
[[ "$skills" =~ $skills_pattern ]] || exit 96
prompt="${context#*"$context_suffix"}"
printf '%s\n' 'Planner purpose forwarded' >> "$fixture_log/fixture-context.log"
if [[ "$*" == *"exec --color never resume"* ]]; then
    mode=resume
    [[ "$*" == *"$session"* ]] || exit 93
else
    mode=new
fi
printf '%s %s\n' "$mode" "$prompt" >> "$fixture_log/fixture-events.log"
printf '%s\n' '{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}'
case "$prompt" in
    fixture-success)
        printf '%s\n' '{"type":"item.started","item":{"id":"QA_SENTINEL_RAW_ID","type":"command_execution","status":"in_progress","command":"cat QA_SENTINEL_RAW_COMMAND"}}'
        printf '%s\n' '{"type":"item.completed","item":{"id":"QA_SENTINEL_RAW_ID","type":"command_execution","status":"completed","exit_code":0,"aggregated_output":"QA_SENTINEL_RAW_OUTPUT"}}'
        printf '%s\n' '{"type":"item.updated","item":{"id":"ok","type":"agent_message","text":"fixture-stream"}}'
        /bin/sleep 0.7
        printf '%s\n' '{"type":"item.completed","item":{"id":"ok","type":"agent_message","text":"fixture-stream-complete"}}'
        ;;
    fixture-stop)
        printf '%s\n' '{"type":"item.updated","item":{"id":"stop","type":"agent_message","text":"fixture-stop-partial"}}'
        printf '%s\n' '{"type":"item.started","item":{"id":"QA_SENTINEL_RAW_READ","type":"command_execution","status":"in_progress","command":"head QA_SENTINEL_RAW_PATH"}}'
        /bin/sleep 4
        printf '%s\n' '{"type":"item.completed","item":{"id":"QA_SENTINEL_RAW_READ","type":"command_execution","status":"completed","exit_code":0}}'
        printf '%s\n' '{"type":"item.started","item":{"id":"QA_SENTINEL_RAW_WEB","type":"web_search","status":"in_progress","query":"QA_SENTINEL_RAW_QUERY"}}'
        /bin/sleep 8
        printf '%s\n' '{"type":"item.completed","item":{"id":"QA_SENTINEL_RAW_WEB","type":"web_search","status":"completed"}}'
        /bin/sleep 60
        ;;
    fixture-retry)
        if [[ ! -f .retry-seen ]]; then
            : > .retry-seen
            printf '%s\n' '{"type":"turn.failed"}'
            exit 7
        fi
        printf '%s\n' '{"type":"item.completed","item":{"id":"retry","type":"agent_message","text":"fixture-retry-complete"}}'
        ;;
    fixture-detached)
        [[ "$mode" == resume ]] || exit 94
        printf '%s\n' '{"type":"item.completed","item":{"id":"detach","type":"agent_message","text":"fixture-detached-complete"}}'
        ;;
    fixture-resume)
        [[ "$mode" == resume ]] || exit 94
        printf '%s\n' '{"type":"item.completed","item":{"id":"resume","type":"agent_message","text":"fixture-resume-complete"}}'
        ;;
    *) exit 95 ;;
esac
printf '%s\n' '{"type":"turn.completed"}'
