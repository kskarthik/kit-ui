package kitui

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

// AcpManager coordinates the `kit acp` subprocess and connected clients.
type AcpManager struct {
	kitBin  string
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	mu      sync.Mutex
	clients map[chan string]struct{}
}

// NewAcpManager creates a new instance of AcpManager.
func NewAcpManager(kitBin string) *AcpManager {
	return &AcpManager{
		kitBin:  kitBin,
		clients: make(map[chan string]struct{}),
	}
}

// Start spawns the kit acp process.
func (a *AcpManager) Start() error {
	a.mu.Lock()
	defer a.mu.Unlock()

	if a.cmd != nil && a.cmd.Process != nil && a.cmd.ProcessState == nil {
		return nil
	}

	log.Printf("[ACP] Spawning %s acp...", a.kitBin)
	cmd := exec.Command(a.kitBin, "acp")
	cwd, _ := os.Getwd()
	cmd.Dir = cwd

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return fmt.Errorf("stdin pipe: %w", err)
	}

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		stdin.Close()
		return fmt.Errorf("stdout pipe: %w", err)
	}

	stderr, err := cmd.StderrPipe()
	if err != nil {
		stdin.Close()
		stdout.Close()
		return fmt.Errorf("stderr pipe: %w", err)
	}

	if err := cmd.Start(); err != nil {
		stdin.Close()
		stdout.Close()
		stderr.Close()
		return fmt.Errorf("cmd start: %w", err)
	}

	a.cmd = cmd
	a.stdin = stdin

	// Read stdout line by line and broadcast
	go func() {
		scanner := bufio.NewScanner(stdout)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" {
				continue
			}
			a.Broadcast(line)
		}
		if err := scanner.Err(); err != nil {
			log.Printf("[ACP stdout error] %v", err)
		}
	}()

	// Read stderr line by line
	go func() {
		scanner := bufio.NewScanner(stderr)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line != "" {
				log.Printf("[ACP stderr] %s", line)
				logMsg, _ := json.Marshal(map[string]any{
					"jsonrpc": "2.0",
					"method":  "system/log",
					"params": map[string]any{
						"message": line,
						"level":   "warn",
					},
				})
				a.Broadcast(string(logMsg))
			}
		}
	}()

	// Wait for exit
	go func() {
		err := cmd.Wait()
		log.Printf("[ACP] Process exited: %v", err)
		a.mu.Lock()
		a.cmd = nil
		a.stdin = nil
		a.mu.Unlock()

		exitMsg, _ := json.Marshal(map[string]any{
			"jsonrpc": "2.0",
			"method":  "system/exit",
			"params": map[string]any{
				"error": fmt.Sprintf("%v", err),
			},
		})
		a.Broadcast(string(exitMsg))
	}()

	return nil
}

// Send writes raw JSON-RPC to kit acp stdin.
func (a *AcpManager) Send(rawJSON []byte) error {
	a.mu.Lock()
	defer a.mu.Unlock()

	if a.stdin == nil {
		if err := a.startLocked(); err != nil {
			return err
		}
	}

	data := append(bytes.TrimSpace(rawJSON), '\n')
	_, err := a.stdin.Write(data)
	return err
}

func (a *AcpManager) startLocked() error {
	log.Printf("[ACP] Spawning %s acp...", a.kitBin)
	cmd := exec.Command(a.kitBin, "acp")
	cwd, _ := os.Getwd()
	cmd.Dir = cwd

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		stdin.Close()
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		stdin.Close()
		stdout.Close()
		return err
	}

	if err := cmd.Start(); err != nil {
		stdin.Close()
		stdout.Close()
		stderr.Close()
		return err
	}

	a.cmd = cmd
	a.stdin = stdin

	go func() {
		scanner := bufio.NewScanner(stdout)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line != "" {
				a.Broadcast(line)
			}
		}
	}()

	go func() {
		scanner := bufio.NewScanner(stderr)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line != "" {
				log.Printf("[ACP stderr] %s", line)
			}
		}
	}()

	go func() {
		_ = cmd.Wait()
		a.mu.Lock()
		a.cmd = nil
		a.stdin = nil
		a.mu.Unlock()
	}()

	return nil
}

// Broadcast sends a message to all active SSE clients.
func (a *AcpManager) Broadcast(line string) {
	a.mu.Lock()
	defer a.mu.Unlock()

	for ch := range a.clients {
		select {
		case ch <- line:
		default:
		}
	}
}

// AddClient registers a new SSE client channel.
func (a *AcpManager) AddClient() chan string {
	a.mu.Lock()
	defer a.mu.Unlock()

	ch := make(chan string, 128)
	a.clients[ch] = struct{}{}
	log.Printf("[SSE] Client connected. Total active: %d", len(a.clients))
	return ch
}

// RemoveClient unregisters an SSE client channel.
func (a *AcpManager) RemoveClient(ch chan string) {
	a.mu.Lock()
	defer a.mu.Unlock()

	delete(a.clients, ch)
	close(ch)
	log.Printf("[SSE] Client disconnected. Total active: %d", len(a.clients))
}

// ClientCount returns the number of active clients.
func (a *AcpManager) ClientCount() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return len(a.clients)
}

// SetupStaticHandler creates an http.Handler that serves static files from
// ./ui (or ../ui) if present on disk (dev mode), or falls back to uiFS (embed mode).
func SetupStaticHandler(uiFS fs.FS) (http.Handler, error) {
	if stat, err := os.Stat("ui"); err == nil && stat.IsDir() {
		log.Println("[Static] Serving assets directly from ./ui (dev mode)")
		return http.FileServer(http.Dir("ui")), nil
	}
	if stat, err := os.Stat("../ui"); err == nil && stat.IsDir() {
		log.Println("[Static] Serving assets directly from ../ui (dev mode)")
		return http.FileServer(http.Dir("../ui")), nil
	}
	if uiFS == nil {
		return nil, fmt.Errorf("static assets not found on disk and no embedded filesystem provided")
	}
	log.Println("[Static] Serving assets from embedded filesystem")
	subFS, err := fs.Sub(uiFS, "ui")
	if err != nil {
		return nil, fmt.Errorf("sub embed filesystem: %w", err)
	}
	return http.FileServer(http.FS(subFS)), nil
}

// Run launches the kit-ui HTTP server and blocks until SIGINT/SIGTERM.
func Run(cfg *Config, uiFS fs.FS) error {
	acpManager := NewAcpManager(cfg.KitBin)
	if err := acpManager.Start(); err != nil {
		log.Printf("Warning: Could not pre-spawn kit acp: %v", err)
	}

	mux := http.NewServeMux()

	// 1. Info endpoint
	mux.HandleFunc("/api/info", func(w http.ResponseWriter, r *http.Request) {
		cwd, _ := os.Getwd()
		info := map[string]any{
			"status":        "ok",
			"cwd":           cwd,
			"kitBin":        cfg.KitBin,
			"activeClients": acpManager.ClientCount(),
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(info)
	})

	// 1b. Directory listing endpoint for folder picker
	mux.HandleFunc("/api/dirs", func(w http.ResponseWriter, r *http.Request) {
		target := strings.TrimSpace(r.URL.Query().Get("path"))
		if target == "" {
			target, _ = os.Getwd()
		}
		target = filepath.Clean(target)
		entries, err := os.ReadDir(target)
		if err != nil {
			http.Error(w, fmt.Sprintf("Cannot read directory: %v", err), http.StatusBadRequest)
			return
		}
		dirs := make([]string, 0)
		for _, entry := range entries {
			if entry.IsDir() && !strings.HasPrefix(entry.Name(), ".") {
				dirs = append(dirs, entry.Name())
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"path":   target,
			"parent": filepath.Dir(target),
			"dirs":   dirs,
		})
	})

	// 2. Server-Sent Events endpoint (/events)
	mux.HandleFunc("/events", func(w http.ResponseWriter, r *http.Request) {
		flusher, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "Streaming unsupported", http.StatusInternalServerError)
			return
		}

		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")
		w.Header().Set("Access-Control-Allow-Origin", "*")

		ch := acpManager.AddClient()
		defer acpManager.RemoveClient(ch)

		// Initial connected comment
		fmt.Fprintf(w, ": connected\n\n")
		flusher.Flush()

		ctx := r.Context()
		ticker := time.NewTicker(25 * time.Second)
		defer ticker.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				fmt.Fprintf(w, ": ping\n\n")
				flusher.Flush()
			case msg, ok := <-ch:
				if !ok {
					return
				}
				fmt.Fprintf(w, "data: %s\n\n", msg)
				flusher.Flush()
			}
		}
	})

	// 3. JSON-RPC POST endpoint (/rpc)
	mux.HandleFunc("/rpc", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}

		body, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, "Failed to read request body", http.StatusBadRequest)
			return
		}

		// Handle session/delete directly or auto-inject cwd if session/new
		var rpcReq struct {
			ID     any            `json:"id"`
			Method string         `json:"method"`
			Params map[string]any `json:"params"`
		}
		if err := json.Unmarshal(body, &rpcReq); err == nil {
			if rpcReq.Method == "session/delete" {
				sessionID, _ := rpcReq.Params["sessionId"].(string)
				cwd, _ := os.Getwd()
				if err := DeleteLocalSession(sessionID, cwd, acpManager); err != nil {
					log.Printf("[Session] Delete error: %v", err)
				}
				if rpcReq.ID != nil {
					resp := map[string]any{
						"jsonrpc": "2.0",
						"id":      rpcReq.ID,
						"result": map[string]any{
							"status": "ok",
						},
					}
					respBytes, _ := json.Marshal(resp)
					acpManager.Broadcast(string(respBytes))
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusOK)
				w.Write([]byte(`{"status":"ok"}`))
				return
			}

			if rpcReq.Method == "session/new" {
				if rpcReq.Params == nil {
					rpcReq.Params = make(map[string]any)
				}
				cwdVal, _ := rpcReq.Params["cwd"].(string)
				if strings.TrimSpace(cwdVal) == "" {
					cwd, _ := os.Getwd()
					rpcReq.Params["cwd"] = cwd

					var fullMsg map[string]any
					if err := json.Unmarshal(body, &fullMsg); err == nil {
						fullMsg["params"] = rpcReq.Params
						body, _ = json.Marshal(fullMsg)
					}
				}
			}
		}

		if err := acpManager.Send(body); err != nil {
			http.Error(w, fmt.Sprintf("Failed to send to agent: %v", err), http.StatusInternalServerError)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		w.Write([]byte(`{"status":"ok"}`))
	})

	// 4. Session management REST endpoint (/api/sessions)
	mux.HandleFunc("/api/sessions", func(w http.ResponseWriter, r *http.Request) {
		cwd, _ := os.Getwd()
		w.Header().Set("Content-Type", "application/json")

		switch r.Method {
		case http.MethodGet:
			queryCwd := r.URL.Query().Get("cwd")
			if queryCwd == "" {
				queryCwd = cwd
			} else if queryCwd == "all" {
				queryCwd = ""
			}
			sessions, err := ListLocalSessions(queryCwd)
			if err != nil {
				http.Error(w, fmt.Sprintf("Failed to list sessions: %v", err), http.StatusInternalServerError)
				return
			}
			if sessions == nil {
				sessions = []SessionMeta{}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"status":   "ok",
				"sessions": sessions,
			})

		case http.MethodDelete, http.MethodPost:
			var sessionID string
			if r.Method == http.MethodDelete {
				sessionID = r.URL.Query().Get("id")
			}
			if sessionID == "" {
				var req struct {
					SessionID string `json:"sessionId"`
				}
				_ = json.NewDecoder(r.Body).Decode(&req)
				sessionID = req.SessionID
			}

			if strings.TrimSpace(sessionID) == "" {
				http.Error(w, "Missing session ID", http.StatusBadRequest)
				return
			}

			if err := DeleteLocalSession(sessionID, cwd, acpManager); err != nil {
				http.Error(w, fmt.Sprintf("Failed to delete session: %v", err), http.StatusNotFound)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"status": "ok",
			})

		default:
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		}
	})

	// 5. Static Files (Dev mode: ./ui on disk, fallback to embed)
	staticHandler, err := SetupStaticHandler(uiFS)
	if err != nil {
		return fmt.Errorf("static handler: %w", err)
	}
	mux.Handle("/", staticHandler)

	srv := &http.Server{
		Addr:    cfg.ListenAddr,
		Handler: mux,
	}

	go func() {
		log.Println("===============================================")
		log.Println("kit-ui Web Server running at:")
		log.Printf("http://%s", cfg.DisplayAddr())
		log.Printf("Kit Binary: %s", cfg.KitBin)
		log.Println("SSE Endpoint: /events | RPC Endpoint: /rpc")
		log.Println("===============================================")

		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("Server error: %v", err)
		}
	}()

	// Graceful shutdown
	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit
	log.Println("Shutting down kit-ui server...")

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	return srv.Shutdown(ctx)
}
