# Security Policy

## Supported versions

The `main` branch receives security fixes. Use the newest commit.

## Report a vulnerability

1. Do not open a public issue.
2. Use GitHub private vulnerability reporting:
   https://github.com/markus1865/opencode-web/security/advisories/new
3. Include the affected route or component, the steps to reproduce, and the impact.
4. Expect a reply within 7 days.
5. Do not publish the details before a fix is available.

## Scope

The server binds to loopback by default. A report is in scope when it shows a
bypass of the proxy authentication, the file route, the directory picker, or the
Origin checks.
