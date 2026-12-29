package chatstore

import (
	"context"
	"database/sql"
	"encoding/json"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
)

func TestRoleSkillsCompatibility(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t, filepath.Join(t.TempDir(), "roles.db"))
	input := AgentInput{Name: "Designer", Avatar: "black", Role: "design"}
	agent, err := store.CreateAgent(ctx, input)
	must(t, err)
	if !slices.Equal(agent.SkillIDs, []string{"ui-design", "visual-design", "prototyping"}) || agent.PermissionMode != PermissionReadOnly {
		t.Fatalf("unexpected defaults: %+v", agent)
	}

	input.SkillIDs = []string{}
	agent, err = store.UpdateAgent(ctx, agent.ID, input)
	must(t, err)
	if agent.SkillIDs == nil || len(agent.SkillIDs) != 0 {
		t.Fatal("explicit empty skills lost")
	}

	// Legacy JSON omits both fields; preserve even an explicitly empty selection.
	must(t, json.Unmarshal([]byte(`{"name":"Renamed","avatar":"orange","provider":"codex"}`), &input))
	input.Role, input.SkillIDs = "", nil
	agent, err = store.UpdateAgent(ctx, agent.ID, input)
	must(t, err)
	if agent.Role != "design" || len(agent.SkillIDs) != 0 || agent.Name != "Renamed" {
		t.Fatalf("legacy edit lost role skills: %+v", agent)
	}

	input.Role = "code"
	agent, err = store.UpdateAgent(ctx, agent.ID, input)
	must(t, err)
	if !slices.Equal(agent.SkillIDs, []string{"coding", "debugging", "testing", "architecture"}) {
		t.Fatalf("role change did not apply defaults: %+v", agent)
	}

	for _, ids := range [][]string{{"unknown"}, {"coding", "coding"}} {
		input.SkillIDs = ids
		_, err = store.UpdateAgent(ctx, agent.ID, input)
		wantError(t, err, ErrInvalid)
	}

	input.Role, input.SkillIDs = "unknown", nil
	_, err = store.UpdateAgent(ctx, agent.ID, input)
	wantError(t, err, ErrInvalid)
	input.Role, input.PermissionMode = "lead", "write"
	_, err = store.UpdateAgent(ctx, agent.ID, input)
	wantError(t, err, ErrInvalid)

	saved, err := store.GetAgent(ctx, agent.ID)
	must(t, err)
	if !reflect.DeepEqual(saved, agent) {
		t.Fatal("invalid edit changed agent")
	}

	catalog := AgentRoleCatalog()
	catalog.Roles[0].DefaultSkillIDs[0] = "bad"
	if AgentRoleCatalog().Roles[0].DefaultSkillIDs[0] == "bad" {
		t.Fatal("catalog can be mutated by caller")
	}
}

func TestProjectRosterIsolationAtomicityAndPersistence(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "roster.sqlite")
	store := openTestStore(t, path)
	a, err := store.CreateAgent(ctx, AgentInput{Name: "Lead", Avatar: "black", Role: "lead"})
	must(t, err)
	b, err := store.CreateAgent(ctx, AgentInput{Name: "Worker", Avatar: "orange", Role: "code"})
	must(t, err)
	p, err := store.CreateProject(ctx, ProjectInput{Name: "A", RootDir: t.TempDir()})
	must(t, err)
	q, err := store.CreateProject(ctx, ProjectInput{Name: "B", RootDir: t.TempDir()})
	must(t, err)

	roster, err := store.ListProjectAgents(ctx, p.ID)
	must(t, err)
	if roster == nil || len(roster) != 0 {
		t.Fatal("new project must have explicit empty roster")
	}

	_, err = store.SetProjectAgents(ctx, p.ID, []string{a.ID, b.ID})
	must(t, err)
	_, err = store.SetProjectAgents(ctx, q.ID, []string{b.ID})
	must(t, err)
	_, err = store.SetProjectAgents(ctx, p.ID, []string{b.ID, "missing"})
	wantError(t, err, ErrNotFound)
	_, err = store.SetProjectAgents(ctx, p.ID, []string{a.ID, a.ID})
	wantError(t, err, ErrInvalid)
	_, err = store.SetProjectAgents(ctx, p.ID, make([]string, MaxProjectAgents+1))
	wantError(t, err, ErrInvalid)
	_, err = store.ListProjectAgents(ctx, "missing")
	wantError(t, err, ErrNotFound)

	must(t, store.Close())
	store = openTestStore(t, path)
	roster, err = store.ListProjectAgents(ctx, p.ID)
	must(t, err)
	if len(roster) != 2 || roster[0].ID != a.ID || roster[1].ID != b.ID {
		t.Fatalf("invalid changes or reopen lost roster: %+v", roster)
	}

	roster, err = store.SetProjectAgents(ctx, p.ID, []string{})
	must(t, err)
	if len(roster) != 0 || roster == nil {
		t.Fatal("explicit clear did not return empty roster")
	}

	roster, err = store.ListProjectAgents(ctx, q.ID)
	must(t, err)
	if len(roster) != 1 || roster[0].ID != b.ID {
		t.Fatal("clearing A changed B")
	}

	must(t, store.DeleteAgent(ctx, b.ID))
	roster, err = store.ListProjectAgents(ctx, q.ID)
	must(t, err)
	if len(roster) != 0 {
		t.Fatal("deleted agent still listed")
	}

	_, err = store.GetAgent(ctx, a.ID)
	must(t, err)
}

func TestRoleMigrationV7RollbackAndHistory(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "v7.sqlite")
	session, messages := createV4Fixture(t, path)
	db, err := sql.Open("sqlite", connectionURI(path))
	must(t, err)
	tx, err := db.BeginTx(ctx, nil)
	must(t, err)
	for i, migration := range [][]string{migrationV5, migrationV6, migrationV7} {
		must(t, applyMigration(ctx, tx, i+5, migration))
	}
	must(t, tx.Commit())
	must(t, db.Close())

	original := migrationV8
	migrationV8 = append(append([]string{}, original...), "invalid fixture statement")
	_, err = Open(ctx, path)
	migrationV8 = original
	if err == nil {
		t.Fatal("expected failed migration")
	}

	db, err = sql.Open("sqlite", connectionURI(path))
	must(t, err)
	var version, columns, tables int
	must(t, db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version))
	must(t, db.QueryRowContext(ctx, "SELECT COUNT(*) FROM pragma_table_info('agents') WHERE name IN ('role','skills_json')").Scan(&columns))
	must(t, db.QueryRowContext(ctx, "SELECT COUNT(*) FROM sqlite_master WHERE name='project_agents'").Scan(&tables))
	must(t, db.Close())
	if version != 7 || columns != 0 || tables != 0 {
		t.Fatalf("rollback left changes: version=%d columns=%d tables=%d", version, columns, tables)
	}

	store := openTestStore(t, path)
	agent, err := store.GetAgent(ctx, session.AgentID)
	must(t, err)
	got, err := store.GetSession(ctx, session.ID)
	must(t, err)
	rows, err := store.ListMessages(ctx, session.ID)
	must(t, err)
	if agent.Role != GeneralRole || !slices.Equal(agent.SkillIDs, []string{"research", "analysis", "documentation"}) || agent.Name != "Historical" || !reflect.DeepEqual(got, session) || !reflect.DeepEqual(rows, messages) {
		t.Fatal("migration damaged existing agent or history")
	}

	must(t, store.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM project_agents").Scan(&tables))
	if tables != 0 {
		t.Fatal("migration invented project membership")
	}
}
