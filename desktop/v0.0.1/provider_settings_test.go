package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/chatstore"
)

func TestProviderSettingsBindingControlsNewTurnsAndPreservesHistory(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX CLI fixture")
	}

	cliDir := t.TempDir()
	t.Setenv("PATH", cliDir)

	fixture := `#!/bin/sh
printf '%s\n' '{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}'
printf '%s\n' '{"type":"item.completed","item":{"id":"item","type":"agent_message","text":"fixture response"}}'
printf '%s\n' '{"type":"turn.completed"}'
`

	if err := os.WriteFile(filepath.Join(cliDir, "codex"), []byte(fixture), 0700); err != nil {
		t.Fatal(err)
	}

	dataDir := t.TempDir()
	registry, err := agentcli.OpenRegistry(filepath.Join(dataDir, "providers.json"))
	if err != nil {
		t.Fatal(err)
	}

	store, err := chatstore.Open(context.Background(), filepath.Join(dataDir, "sessions.sqlite3"))
	if err != nil {
		t.Fatal(err)
	}

	events := make(chan agentruntime.Event, 16)
	service, err := agentruntime.New(store, registry, func(event agentruntime.Event) { events <- event })
	if err != nil {
		store.Close()
		t.Fatal(err)
	}

	workspace := t.TempDir()
	binding := &Runtime{
		service: service, registry: registry, pickedWorkspaces: map[string]struct{}{workspace: {}},
		pickedProviderPaths: make(map[agentcli.ProviderID]string),
	}
	defer binding.shutdown(context.Background())

	settings, err := binding.ListProviderSettings()
	if err != nil || len(settings) != 2 || !settings[0].Enabled || !settings[0].Installed {
		t.Fatalf("provider settings: %+v, %v", settings, err)
	}

	agent, err := binding.CreateAgent(chatstore.AgentInput{Name: "Fixture", Avatar: "black", Provider: "codex"})
	if err != nil {
		t.Fatal(err)
	}

	session, err := binding.CreateSession(chatstore.SessionInput{
		AgentID: agent.ID, Provider: "codex", WorkingDir: workspace, Title: "History",
	})
	if err != nil {
		t.Fatal(err)
	}

	turn, err := binding.Send(session.ID, "fixture")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := binding.ConfigureProvider(agentcli.ProviderConfig{ID: agentcli.Codex}); err != nil {
		t.Fatal(err)
	}

	assertBindingTurn(t, events, turn)

	providers, err := binding.ListProviders()
	if err != nil || providers[0].Enabled || !providers[0].Installed {
		t.Fatalf("provider availability: %+v, %v", providers, err)
	}

	if _, err := binding.Send(session.ID, "disabled"); !errors.Is(err, agentruntime.ErrDisabled) {
		t.Fatalf("disabled provider accepted prompt: %v", err)
	}

	if _, err := binding.CreateSession(chatstore.SessionInput{
		AgentID: agent.ID, Provider: "codex", WorkingDir: workspace,
	}); !errors.Is(err, agentruntime.ErrDisabled) {
		t.Fatalf("disabled provider accepted conversation: %v", err)
	}

	history, err := binding.ListMessages(session.ID)
	if err != nil || len(history) != 2 || history[1].Content != "fixture response" {
		t.Fatalf("history changed: %+v, %v", history, err)
	}
}

func TestProviderCustomPathRequiresNativeSelection(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "windows" && runtime.GOOS != "darwin" {
		t.Skip("native executable fixture")
	}

	registry, err := agentcli.OpenRegistry(filepath.Join(t.TempDir(), "providers.json"))
	if err != nil {
		t.Fatal(err)
	}

	binding := &Runtime{
		registry:            registry,
		pickedProviderPaths: make(map[agentcli.ProviderID]string),
	}

	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}

	data, err := os.ReadFile(executable)
	if err != nil {
		t.Fatal(err)
	}

	name := "codex"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}

	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, data, 0700); err != nil {
		t.Fatal(err)
	}

	canonical, err := registry.ValidateExecutable(agentcli.Codex, path)
	if err != nil {
		t.Fatal(err)
	}

	input := agentcli.ProviderConfig{ID: agentcli.Codex, Enabled: true, ExecutablePath: canonical}
	if _, err := binding.ConfigureProvider(input); !errors.Is(err, errProviderNotPicked) {
		t.Fatalf("unselected executable accepted: %v", err)
	}

	// The Wails picker records a valid canonical path before returning it.
	binding.pickedProviderPaths[agentcli.Codex] = canonical
	setting, err := binding.ConfigureProvider(input)
	if err != nil || !setting.Installed || setting.Source != agentcli.SourceCustom {
		t.Fatalf("selected executable: %+v, %v", setting, err)
	}

	if _, exists := binding.pickedProviderPaths[agentcli.Codex]; exists {
		t.Fatal("native picker approval was not consumed")
	}

	input.Enabled = false
	if _, err := binding.ConfigureProvider(input); err != nil {
		t.Fatal("cannot disable persisted custom provider:", err)
	}

	if _, err := binding.ConfigureProvider(agentcli.ProviderConfig{ID: agentcli.Codex, Enabled: true}); err != nil {
		t.Fatal("cannot reset provider to PATH:", err)
	}
}
