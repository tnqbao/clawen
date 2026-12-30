package agentcli

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"testing"
)

func settingsPath(t *testing.T) string {
	t.Helper()

	return filepath.Join(t.TempDir(), "providers.json")
}

func openTestRegistry(t *testing.T, path string) *Registry {
	t.Helper()

	r, err := OpenRegistry(path)
	if err != nil {
		t.Fatal(err)
	}

	executable := filepath.Join(filepath.Dir(path), "codex")
	if _, err := os.Stat(executable); errors.Is(err, os.ErrNotExist) {
		if err := os.WriteFile(executable, nil, 0700); err != nil {
			t.Fatal(err)
		}
	}

	r.lookPath = func(name string) (string, error) {
		if name != "codex" {
			return "", exec.ErrNotFound
		}

		return executable, nil
	}

	r.lookupPackage = func(ProviderID) (string, error) { return "", exec.ErrNotFound }

	return r
}

func nativeFixture(t *testing.T, id ProviderID) string {
	t.Helper()

	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}

	data, err := os.ReadFile(executable)
	if err != nil {
		t.Fatal(err)
	}

	name := string(id)
	if runtime.GOOS == "windows" {
		name += ".exe"
	}

	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, data, 0700); err != nil {
		t.Fatal(err)
	}

	return path
}

func TestSettingsDefaultsPersistenceAndPhysicalInstallation(t *testing.T) {
	path := settingsPath(t)
	r := openTestRegistry(t, path)
	settings := r.ListSettings()

	if len(settings) != 2 || !settings[0].Enabled || !settings[0].Installed ||
		settings[0].Source != SourcePath || settings[0].ExecutablePath == "" ||
		!settings[1].Enabled || settings[1].Installed {
		t.Fatalf("default settings: %+v", settings)
	}

	disabled, err := r.Configure(ProviderConfig{ID: Codex, Enabled: false})
	if err != nil || disabled.Enabled || !disabled.Installed {
		t.Fatalf("disable: %+v, %v", disabled, err)
	}

	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}

	if runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
		t.Fatalf("settings file mode: %o", info.Mode().Perm())
	}

	reopened := openTestRegistry(t, path)
	settings = reopened.ListSettings()
	if settings[0].Enabled || !settings[0].Installed || !settings[1].Enabled {
		t.Fatalf("settings not preserved: %+v", settings)
	}

	_, err = reopened.Configure(ProviderConfig{ID: Codex, Enabled: true})
	if err != nil {
		t.Fatal(err)
	}

	if !openTestRegistry(t, path).ListSettings()[0].Enabled {
		t.Fatal("enable not persisted")
	}
}

func TestCustomExecutableSettingsSurviveRemovalAndReset(t *testing.T) {
	path := settingsPath(t)
	r := openTestRegistry(t, path)
	executable := nativeFixture(t, Codex)

	canonical, err := r.ValidateExecutable(Codex, executable)
	if err != nil {
		t.Fatal(err)
	}

	input := ProviderConfig{ID: Codex, Enabled: true, ExecutablePath: canonical}
	configured, err := r.Configure(input)
	if err != nil || configured.Source != SourceCustom || !configured.Installed ||
		configured.ExecutablePath != canonical {
		t.Fatalf("custom setting: %+v, %v", configured, err)
	}

	if err := os.Remove(executable); err != nil {
		t.Fatal(err)
	}

	reopened := openTestRegistry(t, path)
	missing := reopened.ListSettings()[0]
	if missing.Source != SourceCustom || missing.Installed || missing.ExecutablePath != canonical {
		t.Fatalf("missing custom selection: %+v", missing)
	}

	input.Enabled = false
	if _, err := reopened.Configure(input); err != nil {
		t.Fatal("cannot disable removed installation:", err)
	}

	reset, err := reopened.Configure(ProviderConfig{ID: Codex, Enabled: true})
	if err != nil || reset.Source != SourcePath || !reset.Installed {
		t.Fatalf("reset: %+v, %v", reset, err)
	}
}

func TestExecutablePathValidation(t *testing.T) {
	r := newTestRegistry()
	path := nativeFixture(t, Codex)

	if _, err := r.ValidateExecutable(Claude, path); !errors.Is(err, ErrExecutable) {
		t.Fatal("another provider's executable accepted:", err)
	}

	if _, err := r.ValidateExecutable(Codex, "codex"); !errors.Is(err, ErrExecutable) {
		t.Fatal("relative path accepted:", err)
	}

	if _, err := r.ValidateExecutable(Codex, filepath.Dir(path)); !errors.Is(err, ErrExecutable) {
		t.Fatal("directory accepted:", err)
	}

	name := "codex"
	if runtime.GOOS == "windows" {
		name += ".cmd"
	}

	script := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(script, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
		t.Fatal(err)
	}

	if _, err := r.ValidateExecutable(Codex, script); !errors.Is(err, ErrExecutable) {
		t.Fatal("arbitrary shell wrapper accepted:", err)
	}
}

func TestApprovedNodePackageLauncher(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlink fixture requires Unix")
	}

	base := t.TempDir()
	path := filepath.Join(base, "node_modules", "@openai", "codex", "bin", "codex.js")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}

	if err := os.WriteFile(path, []byte("#!/usr/bin/env node\n"), 0700); err != nil {
		t.Fatal(err)
	}

	link := filepath.Join(base, "codex")
	if err := os.Symlink(path, link); err != nil {
		t.Fatal(err)
	}

	r := newTestRegistry()
	canonical, err := r.ValidateExecutable(Codex, link)

	want, resolveErr := filepath.EvalSymlinks(path)
	if err != nil || resolveErr != nil || canonical != want {
		t.Fatalf("supported CLI launcher: %q, %v", canonical, err)
	}

	if _, err := r.ValidateExecutable(Claude, link); !errors.Is(err, ErrExecutable) {
		t.Fatal("wrong package launcher accepted:", err)
	}

	bad := filepath.Join(base, "other.js")
	if err := os.WriteFile(bad, []byte("#!/usr/bin/env node\n"), 0700); err != nil {
		t.Fatal(err)
	}

	if _, err := r.ValidateExecutable(Codex, bad); !errors.Is(err, ErrExecutable) {
		t.Fatal("arbitrary Node script accepted:", err)
	}
}

func TestCorruptSettingsFailClosed(t *testing.T) {
	for _, data := range []string{
		"not-json",
		`{"version":2,"providers":[]}`,
		`{"version":1,"providers":[{"id":"shell","enabled":true,"executablePath":""}]}`,
		`{"version":1,"providers":[{"id":"codex","enabled":true,"executablePath":"./codex"}]}`,
		`{"version":1,"providers":[{"id":"codex"},{"id":"codex"}]}`,
		`{"version":1,"providers":[]} {}`,
	} {
		path := settingsPath(t)
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}

		if _, err := OpenRegistry(path); !errors.Is(err, ErrProviderSettings) {
			t.Fatalf("accepted corrupt settings %q: %v", data, err)
		}
	}
}

func TestSettingsWriteErrorDoesNotChangeMemory(t *testing.T) {
	path := settingsPath(t)
	r := openTestRegistry(t, path)

	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}

	if _, err := r.Configure(ProviderConfig{ID: Codex, Enabled: false}); !errors.Is(err, ErrProviderSettings) {
		t.Fatalf("expected write error, got %v", err)
	}

	if !r.ListSettings()[0].Enabled {
		t.Fatal("failed update modified in-memory settings")
	}
}

func TestConcurrentSettingsUpdatesPreserveAllProviders(t *testing.T) {
	path := settingsPath(t)
	r := openTestRegistry(t, path)

	var wg sync.WaitGroup
	for _, id := range []ProviderID{Codex, Claude} {
		wg.Add(1)
		go func() {
			defer wg.Done()

			for range 10 {
				_, err := r.Configure(ProviderConfig{ID: id, Enabled: false})
				if err != nil {
					t.Error(err)
				}

				r.ListSettings()
			}
		}()
	}

	wg.Wait()

	settings := openTestRegistry(t, path).ListSettings()
	if settings[0].Enabled || settings[1].Enabled {
		t.Fatalf("concurrent settings lost a provider: %+v", settings)
	}
}

func TestSettingsJSONContract(t *testing.T) {
	r := newTestRegistry()
	data, err := json.Marshal(r.ListSettings()[0])
	if err != nil {
		t.Fatal(err)
	}

	var fields map[string]any
	if err := json.Unmarshal(data, &fields); err != nil {
		t.Fatal(err)
	}

	for _, name := range []string{"id", "name", "enabled", "installed", "executablePath", "source"} {
		if _, exists := fields[name]; !exists {
			t.Fatalf("missing %q field", name)
		}
	}
}

func TestPreparedTurnSurvivesProviderDisable(t *testing.T) {
	r := fakeRegistry(t, Codex, `
printf '%s\n' '{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}'
printf '%s\n' '{"type":"item.completed","item":{"id":"item","type":"agent_message","text":"answer"}}'
printf '%s\n' '{"type":"turn.completed"}'
`)
	req := Request{Provider: Codex, Prompt: "fixture", WorkingDirectory: t.TempDir()}
	prepared, err := r.Prepare(req)
	if err != nil {
		t.Fatal(err)
	}

	if _, err := r.Configure(ProviderConfig{ID: Codex, Enabled: false}); err != nil {
		t.Fatal(err)
	}

	if _, err := r.Prepare(req); !errors.Is(err, ErrProviderDisabled) {
		t.Fatalf("disabled provider accepted new turn: %v", err)
	}

	var events []Event
	if err := prepared(context.Background(), func(e Event) { events = append(events, e) }); err != nil {
		t.Fatal(err)
	}

	if len(events) != 3 || events[1].Text != "answer" || events[2].Kind != Completed {
		t.Fatalf("previously prepared turn changed: %+v", events)
	}
}
