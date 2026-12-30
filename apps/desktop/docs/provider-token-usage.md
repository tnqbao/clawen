# Provider-reported token usage

Clawen records one optional terminal summary per successful CLI turn, on the
assistant message. This is telemetry, not local prompt caching or a cost estimate.

- Codex: `turn.completed.usage` only. `input_tokens` includes
  `cached_input_tokens`; the latter must not be added to input again.
- Claude Code: successful `result.usage` only. `input_tokens` excludes
  `cache_read_input_tokens` and `cache_creation_input_tokens`. They are
  reported independently, not re-summed from partial messages or model usage.
- Missing counts stay unknown (no field); explicit zero remains zero. Invalid
  negative, non-integer, unsafe-in-JavaScript or inconsistent counts suppress
  usage rather than text output. First terminal summary wins; no repeated-event
  accumulation. Errors/cancellations do not imply completed usage.
- SQLite migration 14 adds an optional bounded summary on assistant messages.
  It commits in the same transaction as completion. Older conversations and
  forked visible transcript copies do not invent or duplicate billing evidence.
- Completed messages display a localized, collapsible Token usage disclosure only
  when the provider supplied valid counts. No prices, inferred savings, prompts,
  cache keys, credentials, or raw provider payloads are recorded.

References:
- [OpenAI Codex exec JSONL example](https://developers.openai.com/blog/eval-skills)
- [Claude usage/cache field definitions](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)

The synthetic parser and runtime fixtures do not call a live provider.
