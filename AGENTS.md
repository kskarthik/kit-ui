# AGENTS.md

Context and operational guidelines for AI agents and automated contributors working on `kit-ui`.

## Project Overview
`kit-ui` is a zero-dependency, single-binary Web UI for the `kit` CLI agent server mode (`kit acp`), communicating via the [Agent Client Protocol (ACP)](https://agentclientprotocol.com/llms.txt) using Server-Sent Events (SSE) and JSON-RPC 2.0.

- **Binary Name:** `kit-ui` (must remain consistent across all build scripts, docs, and flags).
- **Runtime:** Go Standard Library only (`net/http`, `os/exec`, `bufio`, `embed`, etc.). **No external Go dependencies.**
- **Design System:** Strict adherence to **SUSE Corporate Brand Design System (Color & Typography) V2.1** (`DESIGN.md`).

## Codebase Layout
```text
.
├── main.go            # Entrypoint: embeds ui/* via //go:embed and delegates to pkg
├── pkg/
│   ├── cli.go         # CLI flags parsing (-p, -H, -a, -k, -h) and config resolution
│   ├── kit-ui.go      # AcpManager (kit acp stdio coordinator), SSE /events, POST /rpc, HTTP server
│   └── sessions.go    # Session metadata extraction, listing, and filesystem deletion
├── ui/                # Frontend assets (Single Page Application)
│   ├── index.html     # Semantic chat layout with SUSE typography & branding
│   ├── style.css      # SUSE brand theme (Pine, Jungle, Mint, Fog, Persimmon, Waterhole)
│   ├── app.js         # EventSource client, ACP protocol parser, tool cards, slash commands
│   └── vendor/        # Bundled local vendor assets (marked, highlight.js, SUSE & Roboto fonts)
├── go.mod             # Module kit-ui (Go 1.20+)
├── DESIGN.md          # SUSE brand design guidelines
├── AGENTS.md          # This file
└── README.md          # User documentation
```

## Key Architectural Rules
1. **Zero External Go Dependencies**: `go.mod` must not import third-party packages.
2. **Dual-Mode Serving**:
   - In development: when `./ui` exists on disk, `pkg/kit-ui.go` serves files directly from `./ui` for instant browser hot-reload.
   - In production binary: falls back to `embed.FS` embedded in `main.go`.
3. **CWD Auto-Injection**: Any `session/new` JSON-RPC request without a `cwd` must be injected with the current working directory before piping to `kit acp`.
4. **UI Design Compliance**:
   - Headlines: Sentence case, medium weight (`500`), left-aligned. Never ALL CAPS or bold.
   - Status: Semantic geometric symbols: Healthy (`●`), Caution (`▲`), Critical (`■`).

## Common Commands
```bash
# Run in development mode (live reload for ui/)
go run main.go

# Build single standalone binary
go build -o kit-ui main.go

# Formatting
go fmt

# Run with custom port or host
./kit-ui -p 8080 -H 127.0.0.1
./kit-ui --addr :3000
```
