package kitui

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// SessionMeta contains metadata for a Kit session.
type SessionMeta struct {
	SessionID string `json:"sessionId"`
	Title     string `json:"title"`
	UpdatedAt string `json:"updatedAt"`
	Cwd       string `json:"cwd"`
}

// EncodeCwd converts a directory path to the Kit session directory name format.
func EncodeCwd(cwd string) string {
	safe := strings.ReplaceAll(cwd, "\\", "--")
	safe = strings.ReplaceAll(safe, "/", "--")
	safe = strings.ReplaceAll(safe, ":", "")
	safe = strings.Trim(safe, "-")
	if safe == "" {
		return "root"
	}
	return safe
}

// ListLocalSessions reads session metadata from ~/.kit/sessions.
// If cwd is non-empty, it filters sessions to those created in cwd.
func ListLocalSessions(cwd string) ([]SessionMeta, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, fmt.Errorf("user home dir: %w", err)
	}

	sessionsRoot := filepath.Join(home, ".kit", "sessions")
	var targetDirs []string

	if strings.TrimSpace(cwd) != "" {
		encoded := EncodeCwd(cwd)
		targetDirs = append(targetDirs, filepath.Join(sessionsRoot, encoded))
	} else {
		entries, err := os.ReadDir(sessionsRoot)
		if err == nil {
			for _, entry := range entries {
				if entry.IsDir() {
					targetDirs = append(targetDirs, filepath.Join(sessionsRoot, entry.Name()))
				}
			}
		}
	}

	var sessions []SessionMeta
	for _, dir := range targetDirs {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".jsonl") {
				continue
			}
			meta, err := extractSessionMeta(filepath.Join(dir, entry.Name()))
			if err != nil || meta == nil {
				continue
			}
			if cwd != "" && meta.Cwd != "" && meta.Cwd != cwd {
				continue
			}
			sessions = append(sessions, *meta)
		}
	}

	// Sort newest first by UpdatedAt
	sort.Slice(sessions, func(i, j int) bool {
		return sessions[i].UpdatedAt > sessions[j].UpdatedAt
	})

	return sessions, nil
}

// extractSessionMeta reads header and first user message from a session file.
func extractSessionMeta(path string) (*SessionMeta, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	reader := bufio.NewReaderSize(f, 64*1024)

	var header struct {
		Type      string `json:"type"`
		ID        string `json:"id"`
		Timestamp string `json:"timestamp"`
		Cwd       string `json:"cwd"`
	}

	headerLine, err := reader.ReadBytes('\n')
	headerLine = bytes.TrimSpace(headerLine)
	if len(headerLine) == 0 && err != nil {
		return nil, fmt.Errorf("empty session file")
	}

	if err := json.Unmarshal(headerLine, &header); err != nil || header.ID == "" {
		return nil, fmt.Errorf("invalid header")
	}

	meta := &SessionMeta{
		SessionID: header.ID,
		Title:     "New conversation",
		UpdatedAt: header.Timestamp,
		Cwd:       header.Cwd,
	}

	var lastTime string = header.Timestamp
	foundTitle := false

	for {
		line, err := reader.ReadBytes('\n')
		line = bytes.TrimSpace(line)
		if len(line) > 0 {
			var entry struct {
				Type      string `json:"type"`
				Role      string `json:"role"`
				Timestamp string `json:"timestamp"`
				Parts     []struct {
					Type string `json:"type"`
					Data struct {
						Text string `json:"text"`
					} `json:"data"`
				} `json:"parts"`
			}
			if jsonErr := json.Unmarshal(line, &entry); jsonErr == nil {
				if entry.Timestamp != "" {
					lastTime = entry.Timestamp
				}
				if !foundTitle && entry.Role == "user" && len(entry.Parts) > 0 {
					for _, part := range entry.Parts {
						if part.Type == "text" && strings.TrimSpace(part.Data.Text) != "" {
							title := strings.TrimSpace(part.Data.Text)
							if len(title) > 80 {
								title = title[:77] + "..."
							}
							meta.Title = title
							foundTitle = true
							break
						}
					}
				}
			}
		}
		if err != nil {
			if err == io.EOF {
				break
			}
			break
		}
	}

	meta.UpdatedAt = lastTime
	return meta, nil
}

// DeleteLocalSession deletes the session file(s) for the given session ID from ~/.kit/sessions
// and ~/.kit/bare-sessions, and closes it in kit acp if active.
func DeleteLocalSession(sessionID string, serverCwd string, acpMgr *AcpManager) error {
	sessionID = strings.TrimSpace(sessionID)
	if sessionID == "" {
		return fmt.Errorf("session ID is required")
	}

	// Signal kit acp to close the session if active
	if acpMgr != nil {
		req := map[string]any{
			"jsonrpc": "2.0",
			"method":  "session/close",
			"params": map[string]any{
				"sessionId": sessionID,
			},
		}
		data, _ := json.Marshal(req)
		_ = acpMgr.Send(append(data, '\n'))
	}

	home, err := os.UserHomeDir()
	if err != nil {
		return fmt.Errorf("user home dir: %w", err)
	}

	var searchDirs []string
	if serverCwd != "" {
		searchDirs = append(searchDirs, filepath.Join(home, ".kit", "sessions", EncodeCwd(serverCwd)))
	}
	searchDirs = append(searchDirs,
		filepath.Join(home, ".kit", "sessions"),
		filepath.Join(home, ".kit", "bare-sessions"),
	)

	deleted := false
	for _, dir := range searchDirs {
		_ = filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(d.Name(), ".jsonl") {
				return nil
			}
			f, err := os.Open(path)
			if err != nil {
				return nil
			}
			scanner := bufio.NewScanner(f)
			var header struct {
				ID string `json:"id"`
			}
			if scanner.Scan() {
				_ = json.Unmarshal(scanner.Bytes(), &header)
			}
			f.Close()

			if header.ID == sessionID {
				_ = os.Remove(path)
				_ = os.Remove(path + ".lock")
				deleted = true
			}
			return nil
		})
		if deleted {
			break
		}
	}

	if !deleted {
		return fmt.Errorf("session %s not found on disk", sessionID)
	}
	return nil
}
