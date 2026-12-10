package kitui

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// Config represents runtime configuration for the kit-ui server.
type Config struct {
	Port       string
	Host       string
	Addr       string
	ListenAddr string
	KitBin     string
	Cwd        string
}

// ParseCLI parses command-line arguments and environment variables into Config.
func ParseCLI(args []string) *Config {
	defaultPort := "3000"
	if p := os.Getenv("PORT"); p != "" {
		defaultPort = p
	}

	defaultHost := "0.0.0.0"
	if h := os.Getenv("BIND_HOST"); h != "" {
		defaultHost = h
	}

	home, _ := os.UserHomeDir()
	defaultCwd := filepath.Join(home, ".kit-ui")
	if c := os.Getenv("KIT_CWD"); c != "" {
		defaultCwd = c
	}

	fs := flag.NewFlagSet("kit-ui", flag.ExitOnError)

	var port string
	fs.StringVar(&port, "port", defaultPort, "HTTP server port (env: PORT)")
	fs.StringVar(&port, "p", defaultPort, "HTTP server port (shorthand)")

	var host string
	fs.StringVar(&host, "host", defaultHost, "HTTP server host/bind address (env: BIND_HOST)")
	fs.StringVar(&host, "H", defaultHost, "HTTP server host (shorthand)")

	var addr string
	fs.StringVar(&addr, "addr", "", "Combined listen address, e.g. '127.0.0.1:8080' or ':3000' (overrides host and port)")
	fs.StringVar(&addr, "a", "", "Combined listen address (shorthand)")

	var kitBin string
	fs.StringVar(&kitBin, "kit", "", "Path to kit binary (default: auto-discovered from $PATH, env: KIT_BIN)")
	fs.StringVar(&kitBin, "k", "", "Path to kit binary (shorthand)")

	var cwd string
	fs.StringVar(&cwd, "cwd", defaultCwd, "Default working directory (env: KIT_CWD)")
	fs.StringVar(&cwd, "c", defaultCwd, "Default working directory (shorthand)")

	fs.Usage = func() {
		fmt.Fprintf(os.Stderr, "kit-ui - Responsive Web UI for Kit Agent Client Protocol (ACP)\n\n")
		fmt.Fprintf(os.Stderr, "Usage:\n")
		fmt.Fprintf(os.Stderr, "  kit-ui [options]\n\n")
		fmt.Fprintf(os.Stderr, "Options:\n")
		fmt.Fprintf(os.Stderr, "  -p, --port string   HTTP server port (default \"3000\", env: PORT)\n")
		fmt.Fprintf(os.Stderr, "  -H, --host string   HTTP server host/bind address (default \"0.0.0.0\", env: BIND_HOST)\n")
		fmt.Fprintf(os.Stderr, "  -a, --addr string   Combined listen address, e.g. '127.0.0.1:8080' or ':3000' (overrides host and port)\n")
		fmt.Fprintf(os.Stderr, "  -k, --kit string    Path to kit binary (default: auto-discovered from $PATH, env: KIT_BIN)\n")
		fmt.Fprintf(os.Stderr, "  -c, --cwd string    Default working directory (default \"~/.kit-ui\", env: KIT_CWD)\n")
		fmt.Fprintf(os.Stderr, "  -h, --help          Show this help message\n")
	}

	_ = fs.Parse(args)

	kitBin = resolveKitBin(kitBin, home)

	cwd = expandHome(cwd, home)
	if abs, err := filepath.Abs(cwd); err == nil {
		cwd = abs
	}
	_ = os.MkdirAll(cwd, 0o755)

	listenAddr := fmt.Sprintf("%s:%s", host, port)
	if addr != "" {
		listenAddr = addr
	}

	return &Config{
		Port:       port,
		Host:       host,
		Addr:       addr,
		ListenAddr: listenAddr,
		KitBin:     kitBin,
		Cwd:        cwd,
	}
}

// DisplayAddr returns a user-friendly browser URL host/port.
func (c *Config) DisplayAddr() string {
	addr := c.ListenAddr
	if strings.HasPrefix(addr, "0.0.0.0:") {
		return "localhost:" + strings.TrimPrefix(addr, "0.0.0.0:")
	} else if strings.HasPrefix(addr, ":") {
		return "localhost" + addr
	}
	return addr
}

// resolveKitBin resolves the kit binary path with precedence:
// CLI flag (-k/--kit) > KIT_BIN env var > $PATH auto-discovery > "kit".
func resolveKitBin(flagVal, home string) string {
	kitBin := strings.TrimSpace(flagVal)
	if kitBin == "" {
		kitBin = strings.TrimSpace(os.Getenv("KIT_BIN"))
	}
	if kitBin != "" {
		return expandHome(kitBin, home)
	}
	if discovered, err := exec.LookPath("kit"); err == nil {
		return discovered
	}
	return "kit"
}

func expandHome(p, home string) string {
	if home == "" {
		return p
	}
	if strings.HasPrefix(p, "~/") {
		return filepath.Join(home, p[2:])
	}
	if p == "~" {
		return home
	}
	return p
}
