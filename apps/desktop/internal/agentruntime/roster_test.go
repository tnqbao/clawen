package agentruntime

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
)

func TestAgentConfigurationAppliedWithoutChangingStoredPrompt(t *testing.T) {
	store := openStore(t, filepath.Join(t.TempDir(), "sessions.sqlite3"))
	requests := make(chan agentcli.Request, 2)
	events := make(chan Event, 16)
	registry := fakeRegistry{run: func(_ context.Context, request agentcli.Request, emit func(agentcli.Event)) error {
		requests <- request
		emit(agentcli.Event{Kind: agentcli.SessionStarted, SessionID: testProviderSession})
		emit(agentcli.Event{Kind: agentcli.TextDelta, Text: "result"})
		return nil
	}}

	service := newService(t, store, registry, func(event Event) { events <- event })
	input := chatstore.AgentInput{
		Name: "Configured", Avatar: "orange", Purpose: "Review", Persona: "Concise", Provider: "codex",
	}
	agent, err := service.CreateAgent(input)
	if err != nil {
		t.Fatal(err)
	}

	session, err := service.CreateSession(chatstore.SessionInput{
		AgentID: agent.ID, WorkingDir: t.TempDir(),
	})
	if err != nil {
		t.Fatal(err)
	}

	if session.Provider != "codex" || session.AgentID != agent.ID {
		t.Fatalf("configured provider or independent identity lost: %+v", session)
	}

	first, err := service.Send(session.ID, "First question")
	if err != nil {
		t.Fatal(err)
	}

	terminalEvent(t, events, first.ID)
	request := <-requests
	if !strings.Contains(request.Prompt, "Purpose: Review") ||
		!strings.Contains(request.Prompt, "Persona: Concise") ||
		!strings.HasSuffix(request.Prompt, "User request:\nFirst question") {
		t.Fatalf("configuration missing: %+v", request)
	}

	input.Persona = "Detailed"
	if _, err = service.UpdateAgent(agent.ID, input); err != nil {
		t.Fatal(err)
	}

	second, err := service.Send(session.ID, "Follow-up")
	if err != nil {
		t.Fatal(err)
	}

	terminalEvent(t, events, second.ID)
	request = <-requests
	if request.SessionID != testProviderSession ||
		!strings.Contains(request.Prompt, "Persona: Detailed") ||
		!strings.HasSuffix(request.Prompt, "User request:\nFollow-up") {
		t.Fatalf("updated configuration or resume missing: %+v", request)
	}

	history, err := service.ListMessages(session.ID)
	if err != nil || len(history) != 4 ||
		history[0].Content != "First question" || history[2].Content != "Follow-up" {
		t.Fatalf("stored original requests changed: %+v %v", history, err)
	}
}

func TestConfiguredRoleSkillsGuidance(t *testing.T) {
	agent := chatstore.Agent{AgentInput: chatstore.AgentInput{Role: "design", SkillIDs: []string{"ui-design"}, PermissionMode: chatstore.PermissionReadOnly}}
	got := configuredPrompt(agent, "design a UI")
	if !strings.Contains(got, "Role: Design") || !strings.Contains(got, "Design clear, accessible interfaces.") || strings.Contains(got, "Compose coherent visual assets.") || !strings.Contains(got, "do not grant additional tools or permissions") || !strings.HasSuffix(got, "User request:\ndesign a UI") {
		t.Fatalf("unexpected configured guidance: %q", got)
	}

	agent.SkillIDs = []string{}
	got = configuredPrompt(agent, "design a UI")
	if !strings.Contains(got, "Role: Design") || strings.Contains(got, "Skill —") || agent.PermissionMode != chatstore.PermissionReadOnly {
		t.Fatal("disabled skills should not be applied or change permissions")
	}
}

func TestDefaultRolePromptComposition(t *testing.T) {
	store := openStore(t, filepath.Join(t.TempDir(), "sessions.sqlite3"))
	service := newService(t, store, fakeRegistry{}, nil)

	agent, err := service.CreateAgent(chatstore.AgentInput{
		Name: "Fixture planner", Avatar: "black", Provider: "codex",
		Purpose: "Planner", PermissionMode: chatstore.PermissionReadOnly,
	})
	if err != nil {
		t.Fatal(err)
	}

	want := strings.Join([]string{
		"User-authored agent configuration:",
		"Role: General",
		"Skill — Research: Find and assess relevant evidence.",
		"Skill — Analysis: Evaluate findings and tradeoffs.",
		"Skill — Documentation: Explain decisions and procedures clearly.",
		"Role and skills are guidance only; they do not grant additional tools or permissions.",
		"Purpose: Planner",
		"User request:\nfixture request",
	}, "\n\n")

	if got := configuredPrompt(agent, "fixture request"); got != want {
		t.Fatalf("default role prompt mismatch: %q", got)
	}

	if agent.PermissionMode != chatstore.PermissionReadOnly {
		t.Fatal("role guidance changed the configured permission")
	}
}
