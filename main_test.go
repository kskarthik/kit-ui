package main

import (
	"io"
	"io/fs"
	"regexp"
	"strings"
	"testing"
)

func TestEmbeddedUIAssets(t *testing.T) {
	requiredFiles := []string{
		"ui/index.html",
		"ui/style.css",
		"ui/app.js",
		"ui/vendor/marked/marked.min.js",
		"ui/vendor/highlight/highlight.min.js",
		"ui/vendor/highlight/github-dark.min.css",
		"ui/vendor/fonts/fonts.css",
		"ui/vendor/fonts/roboto-mono-italic-cyrillic-ext.woff2",
		"ui/vendor/fonts/roboto-mono-italic-cyrillic.woff2",
		"ui/vendor/fonts/roboto-mono-italic-greek.woff2",
		"ui/vendor/fonts/roboto-mono-italic-vietnamese.woff2",
		"ui/vendor/fonts/roboto-mono-italic-latin-ext.woff2",
		"ui/vendor/fonts/roboto-mono-italic-latin.woff2",
		"ui/vendor/fonts/roboto-mono-normal-cyrillic-ext.woff2",
		"ui/vendor/fonts/roboto-mono-normal-cyrillic.woff2",
		"ui/vendor/fonts/roboto-mono-normal-greek.woff2",
		"ui/vendor/fonts/roboto-mono-normal-vietnamese.woff2",
		"ui/vendor/fonts/roboto-mono-normal-latin-ext.woff2",
		"ui/vendor/fonts/roboto-mono-normal-latin.woff2",
		"ui/vendor/fonts/suse-italic-vietnamese.woff2",
		"ui/vendor/fonts/suse-italic-latin-ext.woff2",
		"ui/vendor/fonts/suse-italic-latin.woff2",
		"ui/vendor/fonts/suse-normal-vietnamese.woff2",
		"ui/vendor/fonts/suse-normal-latin-ext.woff2",
		"ui/vendor/fonts/suse-normal-latin.woff2",
	}

	for _, relPath := range requiredFiles {
		file, err := embeddedUI.Open(relPath)
		if err != nil {
			t.Errorf("Expected embedded asset %q was not found: %v", relPath, err)
			continue
		}
		stat, err := file.Stat()
		if err != nil {
			t.Errorf("Could not stat %q: %v", relPath, err)
			file.Close()
			continue
		}
		if stat.Size() == 0 {
			t.Errorf("Embedded asset %q is empty", relPath)
		}
		file.Close()
	}
}

func TestIndexHtmlContainsNoRemoteScriptsOrStyles(t *testing.T) {
	file, err := embeddedUI.Open("ui/index.html")
	if err != nil {
		t.Fatalf("Could not open embedded ui/index.html: %v", err)
	}
	defer file.Close()

	contentBytes, err := io.ReadAll(file)
	if err != nil {
		t.Fatalf("Could not read embedded ui/index.html: %v", err)
	}
	content := string(contentBytes)

	// Verify no remote <script src="http..."> or <link ... href="http...">
	remoteRegex := regexp.MustCompile(`(src|href)=["']https?://[^"']+["']`)
	matches := remoteRegex.FindAllString(content, -1)
	if len(matches) > 0 {
		t.Errorf("ui/index.html still references remote assets: %v", matches)
	}

	// Verify required local assets are linked
	expectedRefs := []string{
		`vendor/fonts/fonts.css`,
		`vendor/highlight/github-dark.min.css`,
		`vendor/marked/marked.min.js`,
		`vendor/highlight/highlight.min.js`,
		`style.css`,
		`app.js`,
	}

	for _, ref := range expectedRefs {
		if !strings.Contains(content, ref) {
			t.Errorf("ui/index.html missing expected local reference %q", ref)
		}
	}
}

func TestFontsCssReferencesValidFiles(t *testing.T) {
	cssFile, err := embeddedUI.Open("ui/vendor/fonts/fonts.css")
	if err != nil {
		t.Fatalf("Could not open embedded fonts.css: %v", err)
	}
	defer cssFile.Close()

	cssBytes, err := io.ReadAll(cssFile)
	if err != nil {
		t.Fatalf("Could not read embedded fonts.css: %v", err)
	}
	css := string(cssBytes)

	// Extract all url('...') references in fonts.css
	urlRegex := regexp.MustCompile(`url\(['"]?([^'")]+)['"]?\)`)
	matches := urlRegex.FindAllStringSubmatch(css, -1)
	if len(matches) == 0 {
		t.Fatalf("No font URLs found in fonts.css")
	}

	subFS, err := fs.Sub(embeddedUI, "ui/vendor/fonts")
	if err != nil {
		t.Fatalf("Failed to create sub filesystem: %v", err)
	}

	for _, match := range matches {
		fontFilename := match[1]
		// Clean leading ./ if present
		fontFilename = strings.TrimPrefix(fontFilename, "./")
		f, err := subFS.Open(fontFilename)
		if err != nil {
			t.Errorf("fonts.css references font %q which cannot be opened: %v", fontFilename, err)
			continue
		}
		stat, _ := f.Stat()
		if stat.Size() == 0 {
			t.Errorf("font file %q referenced in fonts.css is empty", fontFilename)
		}
		f.Close()
	}
}
