package chatstore

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
)

func TestProjectHistorySearchIsolationAndLifecycle(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "history.sqlite")
	f := makeTeamFixture(t, path)
	s := f.store
	source, err := s.CreateSession(ctx, SessionInput{AgentID: f.lead.ID, Provider: "codex", WorkspaceID: f.workspace.ID})
	must(t, err)
	first := completedForkTurn(t, s, source.ID, "MỘT bộ nhớ", strings.Repeat("prefix ", 90)+"Điều phối dữ liệu [x].")
	other, err := s.CreateProject(ctx, ProjectInput{Name: "Other", RootDir: t.TempDir()})
	must(t, err)
	workspaces, err := s.ListWorkspaces(ctx, other.ID)
	must(t, err)
	foreign, err := s.CreateSession(ctx, SessionInput{AgentID: f.lead.ID, Provider: "codex", WorkspaceID: workspaces[0].ID})
	must(t, err)
	completedForkTurn(t, s, foreign.ID, "dieu phoi foreign leakage", "foreign")
	internal, err := s.CreateTeamSession(ctx, SessionInput{AgentID: f.lead.ID, Provider: "codex", WorkspaceID: f.workspace.ID})
	must(t, err)
	completedForkTurn(t, s, internal.ID, "dieu phoi internal leakage", "internal")
	personal := createTestSession(t, s, "Personal")
	completedForkTurn(t, s, personal.ID, "dieu phoi unregistered leakage", "personal")
	assertHits := func(query string, n int) HistorySearchResult {
		t.Helper()
		result, err := s.SearchProjectHistory(ctx, HistorySearchInput{ProjectID: f.workspace.ProjectID, Query: query})
		must(t, err)
		if len(result.Hits) != n {
			t.Fatalf("query %q: got %d hits, want %d", query, len(result.Hits), n)
		}
		return result
	}
	for _, q := range []string{"MOT bo nho", "một", "dieu phoi", "[x]"} {
		hit := assertHits(q, 1).Hits[0]
		if hit.SessionID != source.ID {
			t.Fatal("source scope differs")
		}
	}
	hit := assertHits("dieu phoi", 1).Hits[0]
	if hit.MessageID != first.Assistant.ID || !strings.Contains(hit.Excerpt, "Điều phối") || len([]rune(hit.Excerpt)) > 242 {
		t.Fatalf("bad source excerpt: %+v", hit)
	}
	assertHits("foreign leakage", 0)
	assertHits("internal leakage", 0)
	assertHits("unregistered leakage", 0)
	assertHits("' OR 1=1 --", 0)
	fork, err := s.ForkSession(ctx, ForkInput{SessionID: source.ID})
	must(t, err)
	assertHits("dieu phoi", 2)
	// A running/failed turn must not expose even its completed user bubble.
	running := startTestTurn(t, s, source.ID, "unfinished sentinel")
	assertHits("unfinished sentinel", 0)
	must(t, s.FinishTurn(ctx, running.ID, StatusFailed, "synthetic error"))
	assertHits("unfinished sentinel", 0)
	// Deletion reflected immediately: no stored duplicate search index.
	_, err = s.db.ExecContext(ctx, "DELETE FROM sessions WHERE id=?", fork.ID)
	must(t, err)
	assertHits("dieu phoi", 1)
	must(t, s.Close())
	s = openTestStore(t, path)
	assertHits("dieu phoi", 1)
	for _, in := range []HistorySearchInput{{Query: "mot"}, {ProjectID: "absent", Query: "mot"}, {ProjectID: f.workspace.ProjectID, Query: strings.Repeat("x", 129)}} {
		if _, err := s.SearchProjectHistory(ctx, in); err == nil {
			t.Fatal("invalid search accepted")
		}
	}
}

func TestProjectHistorySearchBounded(t *testing.T) {
	ctx := context.Background()
	f := makeTeamFixture(t, filepath.Join(t.TempDir(), "history.sqlite"))
	session, err := f.store.CreateSession(ctx, SessionInput{AgentID: f.lead.ID, Provider: "codex", WorkspaceID: f.workspace.ID})
	must(t, err)
	for range historySearchResults + 1 {
		completedForkTurn(t, f.store, session.ID, "bounded result", "response")
	}
	completedForkTurn(t, f.store, session.ID, "unrelated", strings.Repeat("z", historySearchBodyBytes+1))
	result, err := f.store.SearchProjectHistory(ctx, HistorySearchInput{ProjectID: f.workspace.ProjectID, Query: "bounded result"})
	must(t, err)
	if len(result.Hits) != historySearchResults || !result.Limited {
		t.Fatal("bounded result flag missing")
	}
}
