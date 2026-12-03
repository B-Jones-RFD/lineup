# Security Policy

This package is a library of types and functions. Security reports are
taken seriously.

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.x     | Yes       |

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

Use GitHub's private vulnerability reporting:
<https://github.com/B-Jones-RFD/lineup/security/advisories/new>.

Include what you found, how to reproduce it, and the version affected. You
should hear back within a week. If the report is confirmed, a fix will be
released as a patch and a GitHub Security Advisory published once it is
available.

## Scope notes

- The package handles no credentials and performs no I/O itself.
- Effects it runs on your behalf (tasks, and the listeners you subscribe) are
  your code; the package only schedules and cancels them.
- Browsers with Baseline Widely available features are in scope, as is Node.
- A task's meta and progress are held in memory, and written nowhere, until
  the task has settled and the lineup drops it (see `retainSettled`).
