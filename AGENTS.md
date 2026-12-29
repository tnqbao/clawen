# Clawen contribution guide

- Write small, readable modules with clear responsibilities and extension points.
- Avoid redundant/dead code, magic names or values, deeply nested conditionals,
  and N+1 database queries. Use descriptive names, constants, early returns,
  and set-based queries where appropriate.
- Leave a blank line between logical code blocks. Keep formatting idiomatic.
- Add focused tests for behavior and regressions. Run the relevant checks before
  opening a pull request.
- Use `feat/*` and `fix/*` branches. Keep commits and pull requests narrowly
  scoped; target `develop` for normal changes.
- Follow commit format `#feat(module-type): short detail` (or the appropriate
  type, such as `#fix` or `#docs`). Reserve `master` for release PRs.
- Keep secrets, machine-local data, generated build output, and original private
  asset sources out of version control.
