package chatstore

import (
	"context"
	"path/filepath"
	"reflect"
	"strconv"
	"testing"
)

func TestProjectMemoryMigrationScopeAndProvenance(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "history.sqlite")
	f := makeTeamFixture(t, path)
	s := f.store
	source, err := s.CreateSession(ctx, SessionInput{AgentID: f.lead.ID, Provider: "codex", WorkspaceID: f.workspace.ID})
	must(t, err)
	turn := completedForkTurn(t, s, source.ID, "Context source", "Điều phối dữ liệu")
	original, err := s.ListMessages(ctx, source.ID)
	must(t, err)
	_, err = s.db.ExecContext(ctx, "DROP TABLE project_memory; PRAGMA user_version=15")
	must(t, err)
	must(t, s.Close())
	s = openTestStore(t, path)
	after, err := s.ListMessages(ctx, source.ID)
	must(t, err)
	if !reflect.DeepEqual(original, after) {
		t.Fatal("migration changed history")
	}
	project := f.workspace.ProjectID
	hits, err := s.SearchProjectHistory(ctx, HistorySearchInput{ProjectID: project, Query: "dieu phoi"})
	must(t, err)
	hit := hits.Hits[0]
	if hit.MessageID != turn.Assistant.ID || hit.Revision == "" {
		t.Fatal("missing source revision")
	}
	note, err := s.SaveProjectMemory(ctx, ProjectMemoryInput{ProjectID: project, Title: "Decision", Body: "User-approved summary", SourceMessageID: hit.MessageID, SourceRevision: hit.Revision})
	must(t, err)
	if note.SourceSessionID != source.ID || note.Revision != 1 {
		t.Fatal("missing provenance")
	}
	other, err := s.CreateProject(ctx, ProjectInput{Name: "Other", RootDir: t.TempDir()})
	must(t, err)
	list, err := s.ListProjectMemory(ctx, other.ID)
	must(t, err)
	if len(list) != 0 {
		t.Fatal("memory leak")
	}
	_, err = s.SaveProjectMemory(ctx, ProjectMemoryInput{ProjectID: other.ID, Title: "x", Body: "x", SourceMessageID: hit.MessageID, SourceRevision: hit.Revision})
	wantError(t, err, ErrNotFound)
	_, err = s.SaveProjectMemory(ctx, ProjectMemoryInput{ProjectID: project, Title: "x", Body: "x", SourceMessageID: hit.MessageID, SourceRevision: "stale"})
	wantError(t, err, ErrConflict)
	ref := ContextRef{Kind: "memory", ID: note.ID, Revision: strconv.FormatInt(note.Revision, 10)}
	msg := ContextRef{Kind: "message", ID: hit.MessageID, Revision: hit.Revision, Query: "dieu phoi"}
	resolved, err := s.ResolveProjectContext(ctx, project, []ContextRef{ref, msg})
	must(t, err)
	if resolved[0].Body != note.Body || resolved[1].Body != hit.Excerpt {
		t.Fatal("unreviewed context")
	}
	_, err = s.ResolveProjectContext(ctx, other.ID, []ContextRef{ref})
	wantError(t, err, ErrNotFound)
	_, err = s.ResolveProjectContext(ctx, project, []ContextRef{ref, ref})
	wantError(t, err, ErrInvalid)
	edited, err := s.SaveProjectMemory(ctx, ProjectMemoryInput{ID: note.ID, ProjectID: project, Revision: 1, Title: "Decision", Body: "Updated"})
	must(t, err)
	if edited.Revision != 2 || edited.SourceMessageID != hit.MessageID {
		t.Fatal("provenance or revision lost")
	}
	_, err = s.ResolveProjectContext(ctx, project, []ContextRef{ref})
	wantError(t, err, ErrConflict)
	must(t, s.Close())
	s = openTestStore(t, path)
	list, err = s.ListProjectMemory(ctx, project)
	must(t, err)
	if len(list) != 1 || list[0].Body != "Updated" {
		t.Fatal("memory not durable")
	}
	wantError(t, s.DeleteProjectMemory(ctx, other.ID, note.ID, 2), ErrNotFound)
	wantError(t, s.DeleteProjectMemory(ctx, project, note.ID, 1), ErrNotFound)
	must(t, s.DeleteProjectMemory(ctx, project, note.ID, 2))
	_, err = s.ResolveProjectContext(ctx, project, []ContextRef{{Kind: "memory", ID: note.ID, Revision: "2"}})
	wantError(t, err, ErrNotFound)
	_, err = s.db.ExecContext(ctx, "DELETE FROM sessions WHERE id=?", source.ID)
	must(t, err)
	_, err = s.ResolveProjectContext(ctx, project, []ContextRef{msg})
	wantError(t, err, ErrNotFound)
}
