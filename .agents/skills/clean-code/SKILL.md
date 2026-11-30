---
name: clean-code
description: Use when writing, refactoring, or reviewing code to enforce single-responsibility functions, shallow nesting, early returns, no duplicated logic, and clear naming.
---

# Clean Code

Write and refactor code so a senior engineer would approve the diff without comments.

## Core Rules

1. **No duplicated logic:** If two blocks in your change (or in your change and the existing code) look alike, extract a shared helper or parameterize the differences.
2. **Small, single-purpose functions:** Keep functions focused with shallow nesting; extract well-named helpers and use early returns instead of deep `if/else` trees.
3. **Handle variants uniformly:** Prefer a mapping, table, or shared code path over repetitive `if/elif` or `switch` special cases.
4. **Reuse existing repo patterns:** Check for existing helpers, base classes, and utilities before writing new ones.
5. **Clear naming and purposeful comments:** Use descriptive names. Comment the non-obvious *why*, never the *what*. Preserve existing unrelated comments and docstrings.
6. **Keep refactors local:** Don't rewrite unrelated code or shared test harnesses unless required by the task.

## Workflow

1. Read the target file(s) and surrounding helpers first.
2. Plan the minimal, cleanest structure before editing.
3. Apply the change, keeping functions small and edge-case guards intact.
4. Run the relevant linter, typechecker, and tests to verify behavior is preserved.
