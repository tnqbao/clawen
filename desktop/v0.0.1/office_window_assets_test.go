package main

import (
	"encoding/json"
	"errors"
	"io/fs"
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
		"runtime-chat.js":      {Data: []byte("private chat")},
		"shell.js":             {Data: []byte("private shell")},
	}}

	for path, want := range map[string]string{
		"index.html": "office", "theme.css": "theme",
		"team-office-state.js": "visual projection", "office-header.js": "office header projection",
	} {
		got, err := fs.ReadFile(assets, path)
		if err != nil || string(got) != want {
			t.Fatalf("%s: got %q, %v", path, got, err)
		}
	}

	for _, path := range []string{"shell.js", "runtime-chat.js"} {
		if _, err := assets.Open(path); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("unrelated asset %s exposed to Office: %v", path, err)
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
