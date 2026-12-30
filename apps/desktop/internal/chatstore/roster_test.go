package chatstore

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestFreshRosterAndCRUD(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "history.sqlite")
	store := openTestStore(t, path)

	agents, err := store.ListAgents(ctx)
	must(t, err)
	projects, err := store.ListProjects(ctx)
	must(t, err)
	workspaces, err := store.ListWorkspaces(ctx, "")
	must(t, err)
	if len(agents) != 0 || len(projects) != 0 || len(workspaces) != 0 {
		t.Fatal("fresh database must not invent agents, projects or workspaces")
	}

	input := AgentInput{Name: "Coder", Avatar: "orange", Purpose: "Review", Persona: "Concise", Provider: "codex"}
	first, err := store.CreateAgent(ctx, input)
	must(t, err)
	second, err := store.CreateAgent(ctx, input)
	must(t, err)
	if first.ID == second.ID || first.ID == first.Avatar || first.Legacy ||
		first.PermissionMode != PermissionReadOnly {
		t.Fatalf("identities must be independent: %+v %+v", first, second)
	}

	input.Name = "Changed"
	input.Provider = "claude"
	updated, err := store.UpdateAgent(ctx, first.ID, input)
	must(t, err)
	if updated.ID != first.ID || updated.Name != input.Name || updated.Provider != "claude" {
		t.Fatalf("unexpected edit: %+v", updated)
	}

	root := t.TempDir()
	project, err := store.CreateProject(ctx, ProjectInput{Name: "Work", RootDir: root})
	must(t, err)
	dirs, err := store.ListWorkspaces(ctx, project.ID)
	must(t, err)
	if len(dirs) != 1 || dirs[0].Path != root || dirs[0].ProjectID != project.ID {
		t.Fatalf("project must create its real root workspace: %+v", dirs)
	}

	standalone, err := store.CreateWorkspace(ctx, WorkspaceInput{Name: "Same real folder", Path: root})
	must(t, err)
	if standalone.ID == dirs[0].ID || standalone.ProjectID != "" {
		t.Fatal("standalone folder and project workspace are distinct")
	}

	_, err = store.CreateWorkspace(ctx, WorkspaceInput{Path: root})
	wantError(t, err, ErrConflict)

	session, err := store.CreateSession(ctx, SessionInput{
		AgentID: first.ID, Provider: "codex", WorkspaceID: dirs[0].ID,
	})
	must(t, err)
	if session.WorkspaceID != dirs[0].ID || session.ProjectID != project.ID || session.WorkingDir != root {
		t.Fatalf("bad association: %+v", session)
	}

	wantError(t, store.DeleteAgent(ctx, first.ID), ErrAssociated)
	wantError(t, store.DeleteWorkspace(ctx, dirs[0].ID), ErrAssociated)
	wantError(t, store.DeleteProject(ctx, project.ID), ErrAssociated)

	_, err = store.UpdateWorkspace(ctx, dirs[0].ID, WorkspaceInput{
		Name: "Move", Path: t.TempDir(), ProjectID: project.ID,
	})
	wantError(t, err, ErrAssociated)

	marker := filepath.Join(root, "keep.txt")
	must(t, os.WriteFile(marker, []byte("keep"), 0600))
	must(t, store.DeleteWorkspace(ctx, standalone.ID))
	must(t, store.DeleteAgent(ctx, second.ID))
	_, err = os.Stat(marker)
	must(t, err)

	must(t, store.Close())
	store = openTestStore(t, path)
	persisted, err := store.GetAgent(ctx, first.ID)
	must(t, err)
	saved, err := store.GetSession(ctx, session.ID)
	must(t, err)
	if persisted.Name != "Changed" || persisted.Persona != "Concise" || saved.ProjectID != project.ID {
		t.Fatalf("roster or association lost on reopen: %+v %+v", persisted, saved)
	}
}

func TestRosterInputRestrictions(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t, filepath.Join(t.TempDir(), "history.sqlite"))
	invalid := []AgentInput{
		{Name: "", Avatar: "black"},
		{Name: "Agent", Avatar: "../other.png"},
		{Name: "Agent", Avatar: "black", Provider: "shell"},
		{Name: "Agent", Avatar: "black", PermissionMode: "full-access"},
	}
	for _, input := range invalid {
		_, err := store.CreateAgent(ctx, input)
		wantError(t, err, ErrInvalid)
	}

	_, err := store.CreateProject(ctx, ProjectInput{Name: "Fake", RootDir: "relative"})
	wantError(t, err, ErrInvalid)
	_, err = store.CreateWorkspace(ctx, WorkspaceInput{Name: "Missing", Path: filepath.Join(t.TempDir(), "absent")})
	wantError(t, err, ErrInvalid)

	emptyProject, err := store.CreateProject(ctx, ProjectInput{Name: "Empty", RootDir: t.TempDir()})
	must(t, err)
	items, err := store.ListWorkspaces(ctx, emptyProject.ID)
	must(t, err)
	must(t, store.DeleteWorkspace(ctx, items[0].ID))
	must(t, store.DeleteProject(ctx, emptyProject.ID))

	_, err = os.Stat(emptyProject.RootDir)
	must(t, err)
	wantError(t, store.DeleteProject(ctx, emptyProject.ID), ErrNotFound)
}

func TestLegacyV1MigrationPreservesHistory(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "history.sqlite")
	db, err := sql.Open("sqlite", connectionURI(path))
	must(t, err)
	tx, err := db.BeginTx(ctx, nil)
	must(t, err)
	must(t, applyMigration(ctx, tx, 1, migrationV1))

	folder := t.TempDir()
	_, err = tx.ExecContext(ctx, `INSERT INTO sessions
		(id,agent_id,provider,working_dir,title,provider_session_id,status,created_at,updated_at)
		VALUES ('old-session','black','codex',?,'Original','resume-id','completed',1,2)`, folder)
	must(t, err)
	_, err = tx.ExecContext(ctx, `INSERT INTO messages
		(id,session_id,turn_id,role,content,status,sequence,created_at,updated_at)
		VALUES ('old-message','old-session','old-turn','assistant','Keep me','completed',1,1,2)`)
	must(t, err)
	must(t, tx.Commit())
	must(t, db.Close())

	store := openTestStore(t, path)
	agents, err := store.ListAgents(ctx)
	must(t, err)
	if len(agents) != 1 || agents[0].ID != "black" || !agents[0].Legacy {
		t.Fatalf("migration must only import actual session agents: %+v", agents)
	}

	dirs, err := store.ListWorkspaces(ctx, "")
	must(t, err)
	if len(dirs) != 1 || !dirs[0].Legacy || dirs[0].Path != folder || dirs[0].ProjectID != "" {
		t.Fatalf("unexpected imported folders: %+v", dirs)
	}

	session, err := store.GetSession(ctx, "old-session")
	must(t, err)
	messages, err := store.ListMessages(ctx, session.ID)
	must(t, err)
	if session.AgentID != "black" || session.WorkspaceID != dirs[0].ID ||
		session.ProviderSessionID != "resume-id" || len(messages) != 1 || messages[0].Content != "Keep me" {
		t.Fatalf("migration lost history: %+v %+v", session, messages)
	}

	_, err = store.GetAgent(ctx, "orange")
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("unused legacy skin became fake agent: %v", err)
	}
}
