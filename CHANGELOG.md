# Changelog

## [0.5.0](https://github.com/Soleone/agent-host/compare/v0.4.1...v0.5.0) (2027-01-02)

### Features

* export raw engine model probing, agy parser, and CLI launcher ([ccd52f1](https://github.com/Soleone/agent-host/commit/ccd52f130ee0b29fbf79da21b25fd130016b55a8))
* expose Claude prompt usage and estimated cost on settlement ([de9d51c](https://github.com/Soleone/agent-host/commit/de9d51c45b840d7ed2dfbe25c17b891e1faf6d38))
* forward optional MCP tool annotations during discovery ([6243dc4](https://github.com/Soleone/agent-host/commit/6243dc4688b1c52d0bb726b991e651ae172f8620))
* support explicit image and text tool results ([633e72a](https://github.com/Soleone/agent-host/commit/633e72a8e9d4d1321533d2aa69f5a68b12cf1c23))

## [0.4.1](https://github.com/Soleone/agent-host/compare/v0.4.0...v0.4.1) (2026-12-30)

### Bug Fixes

* **agy:** show why a step failed, name the app's tool and give the agent every tool's arguments ([fe163e4](https://github.com/Soleone/agent-host/commit/fe163e4dffc1aabfc92cfabe0292ad86fe2bb4d3))

## [0.4.0](https://github.com/Soleone/agent-host/compare/v0.3.1...v0.4.0) (2026-12-29)

### Features

* export shared model discovery and full-access codex protocol ([8d53dd3](https://github.com/Soleone/agent-host/commit/8d53dd30ee0615822c4356f901e60640fee1e987))

## [0.3.1](https://github.com/Soleone/agent-host/compare/v0.3.0...v0.3.1) (2026-12-27)

### Bug Fixes

* split tab-separated agy models output ([2f4bbba](https://github.com/Soleone/agent-host/commit/2f4bbbabb1f4bfc291dc42bf06d15d1954378884))

## [0.3.0](https://github.com/Soleone/agent-host/compare/v0.2.0...v0.3.0) (2026-12-27)

### Features

* add Antigravity (agy) engine support ([bd6a7cf](https://github.com/Soleone/agent-host/commit/bd6a7cf0ae03fdc93a401c59b382e28a5a3ec239))
* add Codex provider and shared disk model cache ([6167699](https://github.com/Soleone/agent-host/commit/6167699df5be8112317366649989ee2a513732ba))

## [0.2.0](https://github.com/Soleone/agent-host/compare/v0.1.1...v0.2.0) (2026-12-23)

### Features

* let an app start the agents its own way ([6ef37c8](https://github.com/Soleone/agent-host/commit/6ef37c8f338c61c71d2dd9f525dcb42f46600a1e))

## 0.1.1 (2026-12-23)

### Features

* let tools notify the open pages ([e094247](https://github.com/Soleone/agent-host/commit/e094247537d3e2aefa8c3abf57bb0edcb49019f7))
* run Claude Code or Pi in an app, limited to the app's tools ([ddb7d8f](https://github.com/Soleone/agent-host/commit/ddb7d8f3e6427032bc4c44f7aea3ec873f9f48c5))

### Bug Fixes

* call Claude Code Claude, which fits a model picker ([bfbc5b5](https://github.com/Soleone/agent-host/commit/bfbc5b5707b361ac1c507ab51752c5e5c7dca834))
* keep tool results that arrive before the reply calling them ends ([fd38931](https://github.com/Soleone/agent-host/commit/fd38931d498807bfbf943ecce6d7ebd06877dffe))
