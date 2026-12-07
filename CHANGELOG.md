# Changelog

## [0.1.1](https://github.com/fwextensions/stdout-mcp/compare/v0.1.0...v0.1.1) (2026-12-07)

### Fixes

* keep a log entry that can't be turned into JSON either ([b82259c](https://github.com/fwextensions/stdout-mcp/commit/b82259cad48c3d4fdc6bf599d3ab3bffd3ba93b6))
* let stdout() be imported and called from Node tests ([d5a0995](https://github.com/fwextensions/stdout-mcp/commit/d5a099529dc2e1aaad90f58564b1338e2c646e59))

## [0.1.0](https://github.com/fwextensions/stdout-mcp/releases/tag/v0.1.0) (2026-12-05)

First release as `stdout-mcp`, replacing the `stdout-ext` package.

### Added

* An MCP server that lets coding agents read the logs, add markers, wait for new messages and reload the extension
* Logs are stored whether or not an agent is connected, including from more than one browser at once
* `stdout()` works from content scripts
* Functions that wrap `console.log()` can be ignored so the source lines of the original callers are reported correctly in the devtools console.
