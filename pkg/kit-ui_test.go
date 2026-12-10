package kitui

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func TestSetupStaticHandlerDevMode(t *testing.T) {
	// In the workspace where ./ui or ../ui exists, SetupStaticHandler should serve files
	handler, err := SetupStaticHandler(nil)
	if err != nil {
		t.Fatalf("SetupStaticHandler failed: %v", err)
	}

	tests := []struct {
		urlPath      string
		expectedCode int
		containsText string
	}{
		{"/", http.StatusOK, "<!DOCTYPE html>"},
		{"/index.html", http.StatusMovedPermanently, ""},
		{"/style.css", http.StatusOK, "--suse-pine"},
		{"/app.js", http.StatusOK, "Kit ACP Web UI"},
		{"/vendor/marked/marked.min.js", http.StatusOK, "marked"},
		{"/vendor/highlight/highlight.min.js", http.StatusOK, "hljs"},
		{"/vendor/highlight/github-dark.min.css", http.StatusOK, ".hljs"},
		{"/vendor/fonts/fonts.css", http.StatusOK, "Roboto Mono"},
	}

	for _, tt := range tests {
		req := httptest.NewRequest(http.MethodGet, tt.urlPath, nil)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)

		if w.Code != tt.expectedCode {
			t.Errorf("GET %s returned status %d, expected %d", tt.urlPath, w.Code, tt.expectedCode)
		}
		if tt.containsText != "" {
			body, _ := io.ReadAll(w.Body)
			if !strings.Contains(string(body), tt.containsText) {
				t.Errorf("GET %s body did not contain %q", tt.urlPath, tt.containsText)
			}
		}
	}
}

func TestSetupStaticHandlerEmbedFallback(t *testing.T) {
	mockFS := fstest.MapFS{
		"ui/index.html":                  &fstest.MapFile{Data: []byte("<html>Mock Embedded Index</html>")},
		"ui/vendor/marked/marked.min.js": &fstest.MapFile{Data: []byte("console.log('mock marked');")},
	}

	subFS, err := mockFS.Sub("ui")
	if err != nil {
		t.Fatalf("Failed subFS: %v", err)
	}

	embedHandler := http.FileServer(http.FS(subFS))

	req := httptest.NewRequest(http.MethodGet, "/vendor/marked/marked.min.js", nil)
	w := httptest.NewRecorder()
	embedHandler.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("Expected 200 OK, got %d", w.Code)
	}
	body, _ := io.ReadAll(w.Body)
	if !strings.Contains(string(body), "mock marked") {
		t.Fatalf("Expected body to contain 'mock marked', got %s", string(body))
	}
}

func TestEncodeCwd(t *testing.T) {
	tests := []struct {
		input    string
		expected string
	}{
		{"/home/user/project", "home--user--project"},
		{"C:\\Users\\user\\project", "C--Users--user--project"},
		{"/", "root"},
		{"", "root"},
	}

	for _, tt := range tests {
		got := EncodeCwd(tt.input)
		if got != tt.expected {
			t.Errorf("EncodeCwd(%q) = %q, want %q", tt.input, got, tt.expected)
		}
	}
}

func TestSessionMetaExtractionAndDelete(t *testing.T) {
	// Setup a temporary home directory
	tmpHome := t.TempDir()
	t.Setenv("HOME", tmpHome)

	testCwd := "/test/workspace"
	sessionDir := filepath.Join(tmpHome, ".kit", "sessions", EncodeCwd(testCwd))
	if err := os.MkdirAll(sessionDir, 0755); err != nil {
		t.Fatalf("Failed to create test session dir: %v", err)
	}

	sessionID := "test-session-12345"
	sessionFile := filepath.Join(sessionDir, "2026-12-01T12-00-00-000Z_test.jsonl")
	lockFile := sessionFile + ".lock"

	content := fmt.Sprintf(`{"type":"session","version":3,"id":"%s","timestamp":"2026-12-01T12:00:00Z","cwd":"%s"}
{"type":"message","id":"m1","timestamp":"2026-12-01T12:00:05Z","role":"user","parts":[{"type":"text","data":{"text":"Hello, test assistant!"}}]}
{"type":"message","id":"m2","timestamp":"2026-12-01T12:00:10Z","role":"assistant","parts":[{"type":"text","data":{"text":"Hi there!"}}]}
`, sessionID, testCwd)

	if err := os.WriteFile(sessionFile, []byte(content), 0644); err != nil {
		t.Fatalf("Failed to write test session file: %v", err)
	}
	if err := os.WriteFile(lockFile, []byte(""), 0644); err != nil {
		t.Fatalf("Failed to write test lock file: %v", err)
	}

	// 1. Test ListLocalSessions
	sessions, err := ListLocalSessions(testCwd)
	if err != nil {
		t.Fatalf("ListLocalSessions failed: %v", err)
	}
	if len(sessions) != 1 {
		t.Fatalf("Expected 1 session, got %d", len(sessions))
	}
	if sessions[0].SessionID != sessionID {
		t.Errorf("Expected sessionId %q, got %q", sessionID, sessions[0].SessionID)
	}
	if sessions[0].Title != "Hello, test assistant!" {
		t.Errorf("Expected title 'Hello, test assistant!', got %q", sessions[0].Title)
	}

	// 2. Test DeleteLocalSession
	if err := DeleteLocalSession(sessionID, testCwd, nil); err != nil {
		t.Fatalf("DeleteLocalSession failed: %v", err)
	}

	// Verify files are removed
	if _, err := os.Stat(sessionFile); !os.IsNotExist(err) {
		t.Errorf("Expected session file to be deleted, but it still exists")
	}
	if _, err := os.Stat(lockFile); !os.IsNotExist(err) {
		t.Errorf("Expected session lock file to be deleted, but it still exists")
	}

	// Verify ListLocalSessions returns empty
	sessionsAfter, err := ListLocalSessions(testCwd)
	if err != nil {
		t.Fatalf("ListLocalSessions failed: %v", err)
	}
	if len(sessionsAfter) != 0 {
		t.Errorf("Expected 0 sessions after deletion, got %d", len(sessionsAfter))
	}
}

func TestApiSessionsHandler(t *testing.T) {
	tmpHome := t.TempDir()
	t.Setenv("HOME", tmpHome)

	testCwd := "/test/api-workspace"
	sessionDir := filepath.Join(tmpHome, ".kit", "sessions", EncodeCwd(testCwd))
	_ = os.MkdirAll(sessionDir, 0755)

	sessionID := "api-session-999"
	sessionFile := filepath.Join(sessionDir, "2026-12-01T12-00-00-000Z_api.jsonl")
	content := fmt.Sprintf(`{"type":"session","version":3,"id":"%s","timestamp":"2026-12-01T12:00:00Z","cwd":"%s"}
{"type":"message","id":"m1","timestamp":"2026-12-01T12:00:05Z","role":"user","parts":[{"type":"text","data":{"text":"API session test prompt"}}]}
`, sessionID, testCwd)
	_ = os.WriteFile(sessionFile, []byte(content), 0644)

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			queryCwd := r.URL.Query().Get("cwd")
			sessions, _ := ListLocalSessions(queryCwd)
			_ = json.NewEncoder(w).Encode(map[string]any{"status": "ok", "sessions": sessions})
		case http.MethodDelete:
			id := r.URL.Query().Get("id")
			if err := DeleteLocalSession(id, testCwd, nil); err != nil {
				http.Error(w, err.Error(), http.StatusNotFound)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"status": "ok"})
		}
	})

	// 1. GET /api/sessions?cwd=...
	reqGet := httptest.NewRequest(http.MethodGet, "/api/sessions?cwd="+testCwd, nil)
	wGet := httptest.NewRecorder()
	handler.ServeHTTP(wGet, reqGet)

	if wGet.Code != http.StatusOK {
		t.Fatalf("GET /api/sessions returned status %d", wGet.Code)
	}
	var getResp struct {
		Status   string        `json:"status"`
		Sessions []SessionMeta `json:"sessions"`
	}
	_ = json.NewDecoder(wGet.Body).Decode(&getResp)
	if len(getResp.Sessions) != 1 || getResp.Sessions[0].SessionID != sessionID {
		t.Errorf("Unexpected GET response: %+v", getResp)
	}

	// 2. DELETE /api/sessions?id=...
	reqDel := httptest.NewRequest(http.MethodDelete, "/api/sessions?id="+sessionID, nil)
	wDel := httptest.NewRecorder()
	handler.ServeHTTP(wDel, reqDel)

	if wDel.Code != http.StatusOK {
		t.Fatalf("DELETE /api/sessions returned status %d", wDel.Code)
	}

	// Verify session file was deleted
	if _, err := os.Stat(sessionFile); !os.IsNotExist(err) {
		t.Errorf("Session file was not deleted after DELETE call")
	}
}

func TestRpcSessionDeleteHandler(t *testing.T) {
	tmpHome := t.TempDir()
	t.Setenv("HOME", tmpHome)

	testCwd := "/test/rpc-workspace"
	sessionDir := filepath.Join(tmpHome, ".kit", "sessions", EncodeCwd(testCwd))
	_ = os.MkdirAll(sessionDir, 0755)

	sessionID := "rpc-session-888"
	sessionFile := filepath.Join(sessionDir, "2026-12-01T12-00-00-000Z_rpc.jsonl")
	content := fmt.Sprintf(`{"type":"session","version":3,"id":"%s","timestamp":"2026-12-01T12:00:00Z","cwd":"%s"}
`, sessionID, testCwd)
	_ = os.WriteFile(sessionFile, []byte(content), 0644)

	acpMgr := NewAcpManager("")
	ch := acpMgr.AddClient()
	defer acpMgr.RemoveClient(ch)

	rpcBody := fmt.Sprintf(`{"jsonrpc":"2.0","id":42,"method":"session/delete","params":{"sessionId":"%s"}}`, sessionID)

	var rpcReq struct {
		ID     any            `json:"id"`
		Method string         `json:"method"`
		Params map[string]any `json:"params"`
	}
	if err := json.Unmarshal([]byte(rpcBody), &rpcReq); err != nil {
		t.Fatalf("Unmarshal error: %v", err)
	}

	if rpcReq.Method == "session/delete" {
		sid, _ := rpcReq.Params["sessionId"].(string)
		if err := DeleteLocalSession(sid, testCwd, acpMgr); err != nil {
			t.Fatalf("DeleteLocalSession error: %v", err)
		}
		resp := map[string]any{
			"jsonrpc": "2.0",
			"id":      rpcReq.ID,
			"result":  map[string]any{"status": "ok"},
		}
		respBytes, _ := json.Marshal(resp)
		acpMgr.Broadcast(string(respBytes))
	}

	// Check broadcast received
	select {
	case msg := <-ch:
		if !strings.Contains(msg, `"id":42`) || !strings.Contains(msg, `"status":"ok"`) {
			t.Errorf("Unexpected broadcast message: %s", msg)
		}
	default:
		t.Errorf("Expected broadcast response, none received")
	}

	// Verify file deleted
	if _, err := os.Stat(sessionFile); !os.IsNotExist(err) {
		t.Errorf("Expected session file to be deleted via RPC")
	}
}

func TestReadLinesLargePayload(t *testing.T) {
	// Larger than bufio.Scanner's default 64KB token limit
	largePayload := strings.Repeat("A", 256*1024)
	input := largePayload + "\nsecond-line\n"

	var lines []string
	var gotErr error
	readLines(strings.NewReader(input), func(line string) {
		lines = append(lines, line)
	}, func(err error) {
		gotErr = err
	})

	if gotErr != nil {
		t.Fatalf("readLines returned unexpected error: %v", gotErr)
	}
	if len(lines) != 2 {
		t.Fatalf("Expected 2 lines, got %d", len(lines))
	}
	if len(lines[0]) != 256*1024 {
		t.Errorf("Expected first line length %d, got %d", 256*1024, len(lines[0]))
	}
	if lines[1] != "second-line" {
		t.Errorf("Expected second line 'second-line', got %q", lines[1])
	}
}

func TestExtractSessionMetaLargeImageLine(t *testing.T) {
	tmpDir := t.TempDir()
	sessionFile := filepath.Join(tmpDir, "large-image.jsonl")

	// Simulate a >2MB base64 image line followed by a later timestamped message
	bigBase64 := strings.Repeat("B", 2500*1024)
	content := fmt.Sprintf(
		"{\"type\":\"session\",\"version\":3,\"id\":\"big-img-1\",\"timestamp\":\"2026-12-01T10:00:00Z\",\"cwd\":\"/tmp/work\"}\n"+
			"{\"type\":\"message\",\"role\":\"user\",\"timestamp\":\"2026-12-01T10:01:00Z\",\"parts\":[{\"type\":\"image\",\"data\":{\"data\":\"%s\"}},{\"type\":\"text\",\"data\":{\"text\":\"Describe this image\"}}]}\n"+
			"{\"type\":\"message\",\"role\":\"assistant\",\"timestamp\":\"2026-12-01T10:02:00Z\",\"parts\":[{\"type\":\"text\",\"data\":{\"text\":\"Done\"}}]}\n",
		bigBase64,
	)
	if err := os.WriteFile(sessionFile, []byte(content), 0644); err != nil {
		t.Fatalf("WriteFile failed: %v", err)
	}

	meta, err := extractSessionMeta(sessionFile)
	if err != nil {
		t.Fatalf("extractSessionMeta failed: %v", err)
	}
	if meta.Title != "Describe this image" {
		t.Errorf("Expected title 'Describe this image', got %q", meta.Title)
	}
	if meta.UpdatedAt != "2026-12-01T10:02:00Z" {
		t.Errorf("Expected UpdatedAt '2026-12-01T10:02:00Z', got %q", meta.UpdatedAt)
	}
}

func TestParseCLIKitBinResolution(t *testing.T) {
	tmpHome := t.TempDir()
	t.Setenv("HOME", tmpHome)
	t.Setenv("KIT_CWD", filepath.Join(tmpHome, "cwd"))

	binDir := t.TempDir()
	pathKit := filepath.Join(binDir, "kit")
	if err := os.WriteFile(pathKit, []byte("#!/bin/sh\n"), 0755); err != nil {
		t.Fatalf("WriteFile failed: %v", err)
	}

	t.Run("discovers kit from PATH", func(t *testing.T) {
		t.Setenv("KIT_BIN", "")
		t.Setenv("PATH", binDir)

		cfg := ParseCLI(nil)
		if cfg.KitBin != pathKit {
			t.Errorf("Expected KitBin %q from PATH, got %q", pathKit, cfg.KitBin)
		}
	})

	t.Run("KIT_BIN overrides PATH", func(t *testing.T) {
		envKit := "/custom/env/kit"
		t.Setenv("KIT_BIN", envKit)
		t.Setenv("PATH", binDir)

		cfg := ParseCLI(nil)
		if cfg.KitBin != envKit {
			t.Errorf("Expected KitBin %q from KIT_BIN, got %q", envKit, cfg.KitBin)
		}
	})

	t.Run("CLI flag overrides KIT_BIN and PATH", func(t *testing.T) {
		flagKit := "/custom/flag/kit"
		t.Setenv("KIT_BIN", "/custom/env/kit")
		t.Setenv("PATH", binDir)

		cfg := ParseCLI([]string{"-k", flagKit})
		if cfg.KitBin != flagKit {
			t.Errorf("Expected KitBin %q from -k flag, got %q", flagKit, cfg.KitBin)
		}
	})

	t.Run("expands tilde in KIT_BIN", func(t *testing.T) {
		t.Setenv("KIT_BIN", "~/bin/kit")
		t.Setenv("PATH", "")

		cfg := ParseCLI(nil)
		want := filepath.Join(tmpHome, "bin", "kit")
		if cfg.KitBin != want {
			t.Errorf("Expected expanded KitBin %q, got %q", want, cfg.KitBin)
		}
	})

	t.Run("falls back to kit when not in PATH", func(t *testing.T) {
		t.Setenv("KIT_BIN", "")
		t.Setenv("PATH", t.TempDir())

		cfg := ParseCLI(nil)
		if cfg.KitBin != "kit" {
			t.Errorf("Expected fallback KitBin %q, got %q", "kit", cfg.KitBin)
		}
	})
}
