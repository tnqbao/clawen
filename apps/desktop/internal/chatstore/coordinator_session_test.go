package chatstore

import (
	"context"
	"path/filepath"
	"testing"
)

func TestCoordinatorSourceScopeAndExactOptions(t *testing.T) {
	ctx := context.Background()
	f := makeTeamFixture(t, filepath.Join(t.TempDir(), "source.sqlite"))
	_, err := f.store.SetProjectAgents(ctx, f.workspace.ProjectID, []string{f.lead.ID, f.first.ID})
	must(t, err)
	input := SessionInput{AgentID: f.lead.ID, WorkspaceID: f.workspace.ID, Provider: "claude", Model: "fixture-model", Effort: "high"}
	chat, err := f.store.CreateSession(ctx, input)
	must(t, err)
	source := CoordinatorSource{SessionID: chat.ID}
	selected, err := f.store.CreateCoordinatorSession(ctx, input, source)
	must(t, err)
	if selected.Provider != chat.Provider || selected.Model != chat.Model || selected.Effort != chat.Effort || !selected.TeamManaged || selected.ProviderSessionID != "" {
		t.Fatal(selected)
	}

	wrongProvider := input
	wrongProvider.Provider = "codex"
	_, err = f.store.CreateCoordinatorSession(ctx, wrongProvider, source)
	wantError(t, err, ErrConflict)
	wrongModel := input
	wrongModel.Model = "different-model"
	_, err = f.store.CreateCoordinatorSession(ctx, wrongModel, source)
	wantError(t, err, ErrConflict)
	wrongAgent := input
	wrongAgent.AgentID = f.first.ID
	_, err = f.store.CreateCoordinatorSession(ctx, wrongAgent, source)
	wantError(t, err, ErrInvalid)
	_, err = f.store.CreateCoordinatorSession(ctx, input, CoordinatorSource{SessionID: selected.ID})
	wantError(t, err, ErrInvalid)
	_, err = f.store.CreateCoordinatorSession(ctx, input, CoordinatorSource{SessionID: selected.ID, ReportRunID: "unrelated"})
	wantError(t, err, ErrInvalid)
	_, err = f.store.CreateTeamSession(ctx, input)
	wantError(t, err, ErrInvalid)
}
