# kit-ui

A lightweight, Single Page Application (SPA) designed to communicate with `kit acp` using the Agent Client Protocol (ACP) over Server-Sent Events (SSE) and HTTP POST JSON-RPC 2.0.

<img width="1880" height="902" alt="image" src="https://github.com/user-attachments/assets/7c7687f4-5bf3-416e-9562-7f218454bba7" />

## Features
- **100% Go Standard Library**: Zero external Go modules (`go.mod` has no external dependencies).
- **Single-Binary & Dev Mode**:
  - **Dev Mode**: When run locally (`go run main.go`), assets are served directly from `./ui` for instant hot-reload on page refresh.
  - **Production Distribution**: Assets are embedded via `//go:embed ui/*` into a single standalone binary (`go build -o kit-ui main.go`).
- **Standard Protocol**:
  - **SSE (`GET /events`)**: Real-time event streaming (`text/event-stream`) with automatic browser reconnection and keep-alive heartbeats.
  - **RPC (`POST /rpc`)**: JSON-RPC 2.0 command submission with automatic working directory injection.
- **Full Agent Client Protocol (ACP)**:
  - Session lifecycle management (create new sessions, switch/resume past sessions, delete sessions).
  - Streaming token chunks (`agent_message_chunk`).
  - Collapsible reasoning/thought inspection (`agent_thought_chunk`).
  - Live tool execution cards with status symbols (`tool_call`, `tool_call_update`).
  - Interactive tool permission approval banner (`session/request_permission`).
  - Multi-step execution plans (`plan`).
  - Slash command autocomplete (`/`) with keyboard navigation.
  - Model and tool approval mode selection.
- **SUSE Corporate Brand Design System V2.1**:
  - Pine (`#0c322c`), Jungle (`#30ba78`), Mint (`#90ebcd`), White (`#ffffff`), and Fog (`#efefef`).
  - Typography: Google Fonts `"SUSE", Verdana, sans-serif` and `"SUSE Mono", "Roboto Mono", monospace`.
  - Sentence-case, medium-weight (`500`), left-aligned headlines.
  - Semantic accessibility status symbols: Healthy (`●`), Caution (`▲`), Critical (`■`).

## Getting Started

### Prerequisites
- Go 1.20+
- `kit` CLI installed and available in `$PATH` (or specified via `KIT_BIN` or `-kit`).

### Running the Server

#### Development Mode
```bash
go run main.go
```
Any edits to HTML, CSS, or JS in `./ui` take effect immediately on browser reload.

#### Building Standalone Binary
```bash
go build -o kit-ui main.go
./kit-ui
```

Then open your browser at **[http://localhost:3000](http://localhost:3000)**.

### Configuration Flags & Environment Variables

| Flag | Alias | Default | Environment | Description |
| :--- | :--- | :--- | :--- | :--- |
| `-p`, `--port` | `-port` | `3000` | `PORT` | HTTP server port |
| `-H`, `--host` | `-host` | `0.0.0.0` | `BIND_HOST` | HTTP server host/bind address |
| `-a`, `--addr` | `-addr` | `""` | — | Combined listen address (e.g. `127.0.0.1:8080`, `:3000`), overrides host/port |
| `-k`, `--kit`  | `-kit`  | `/home/sai/go/bin/kit` | `KIT_BIN` | Path to `kit` binary |
| `-h`, `--help` | `-help` | — | — | Show help message |

#### CLI Examples

```bash
# Run on custom port 8080
./kit-ui -p 8080

# Bind to localhost on port 4000
./kit-ui -H 127.0.0.1 -p 4000

# Specify combined address
./kit-ui --addr 127.0.0.1:8080

# Specify custom kit path
./kit-ui -k /usr/local/bin/kit
```
