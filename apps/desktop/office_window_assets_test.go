package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"path"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"
)

func TestOfficeAssetsExposeOnlyPresentationAndTheme(t *testing.T) {
	assets := officeAssets{fstest.MapFS{
		"office-window.html":   {Data: []byte("office")},
		"theme.css":            {Data: []byte("theme")},
		"team-office-state.js": {Data: []byte("visual projection")},
		"office-header.js":     {Data: []byte("office header projection")},
		"translations.js":      {Data: []byte("locale entry")},
		"locales/generated.js": {Data: []byte("compiled locale messages")},
		"locales/private.js":   {Data: []byte("unrelated module")},
		"runtime-chat.js":      {Data: []byte("private chat")},
		"shell.js":             {Data: []byte("private shell")},
	}}

	for path, want := range map[string]string{
		"index.html": "office", "theme.css": "theme",
		"team-office-state.js": "visual projection", "office-header.js": "office header projection",
		"translations.js": "locale entry", "locales/generated.js": "compiled locale messages",
	} {
		got, err := fs.ReadFile(assets, path)
		if err != nil || string(got) != want {
			t.Fatalf("%s: got %q, %v", path, got, err)
		}
	}

	for _, path := range []string{"shell.js", "runtime-chat.js", "locales/private.js"} {
		if _, err := assets.Open(path); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("unrelated asset %s exposed to Office: %v", path, err)
		}
	}
}

// Walk the actual compiled module graph through the detached asset allowlist.
// Every relative static/dynamic import must be independently permitted.
func TestOfficeEmbeddedModuleImportsResolve(t *testing.T) {
	embedded, err := fs.Sub(frontend, "frontend")
	if err != nil {
		t.Fatal(err)
	}

	assets := officeAssets{embedded}
	imports := regexp.MustCompile(`(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["']([^"']+)["']`)
	visited := make(map[string]bool)
	var visit func(string)
	visit = func(module string) {
		t.Helper()
		if visited[module] {
			return
		}

		visited[module] = true
		data, err := fs.ReadFile(assets, module)
		if err != nil {
			t.Fatalf("detached module %s unavailable: %v", module, err)
		}

		for _, match := range imports.FindAllStringSubmatch(string(data), -1) {
			target := match[1]
			if !strings.HasPrefix(target, "./") && !strings.HasPrefix(target, "../") {
				t.Fatalf("detached module %s imports unexpected target %q", module, target)
			}

			visit(path.Join(path.Dir(module), target))
		}
	}

	visit("office-window.js")

	for _, expected := range []string{"office-header.js", "team-office-state.js", "i18n.js", "translations.js", "locales/generated.js"} {
		if !visited[expected] {
			t.Errorf("detached import scan missed %s", expected)
		}
	}

	for _, denied := range []string{"runtime-chat.js", "shell.js", "runtime-roster.js", "office-window-client.js", "locales/en.json", "locales/vi.json", "locales/private.js"} {
		if _, err := assets.Open(denied); !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("unrelated embedded module %s exposed: %v", denied, err)
		}
	}
}

func TestOfficeTeamPipeContainsOnlyPresentationData(t *testing.T) {
	input := []byte(`{"agents":[],"theme":"light","team":{"sequence":9,"tasks":[{"id":"task","runId":"run","leadId":"lead","workerId":"worker","attemptId":"attempt","status":"failed","goal":"private-goal","result":"private-result","path":"private-path"}],"events":[{"sequence":9,"runId":"run","taskId":"task","attemptId":"attempt","kind":"attempt-finished","status":"failed","idempotencyKey":"private-key"}]}}`)
	var state officeState
	if err := json.Unmarshal(input, &state); err != nil {
		t.Fatal(err)
	}

	got, err := json.Marshal(state)
	if err != nil || state.Team == nil || len(state.Team.Tasks) != 1 || len(state.Team.Events) != 1 {
		t.Fatalf("missing visual state: %s, %v", got, err)
	}

	if strings.Contains(string(got), "private-") || !strings.Contains(string(got), "attempt-finished") {
		t.Fatalf("unexpected pipe payload: %s", got)
	}
}
