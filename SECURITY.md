# Security Policy

## Supported versions

Only the latest released version of Historian for Git receives security fixes.

## Reporting a vulnerability

Please do not report security vulnerabilities in public issues.

Report them privately under
[Security → Advisories → Report a vulnerability](https://github.com/hbre/historian/security/advisories/new).
Include the affected version, the steps to reproduce and the expected impact.

You will get an answer as soon as possible, usually within a week. Once the issue is confirmed, a fix is prepared in a private advisory and released together with a security advisory.

## Scope

Historian runs `git` commands on the repository you open and, if configured, an external diff tool. Reports about the following are especially useful:

- Repository content (file names, commit messages, configuration) that leads to command execution or argument injection
- Behaviour in untrusted workspaces (VS Code Restricted Mode)
- Leaking data from the webview into other origins
