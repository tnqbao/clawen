package chatstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

const workspaceColumns = `id, COALESCE(project_id,''), name, path, legacy, created_at, updated_at`

func normalizeWorkspace(input WorkspaceInput) (WorkspaceInput, error) {
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" {
		input.Name = folderName(input.Path)
	}

	if !validName(input.Name) {
		return WorkspaceInput{}, fmt.Errorf("%w: invalid workspace name", ErrInvalid)
	}

	return input, nil
}

func (s *Store) ListWorkspaces(ctx context.Context, projectID string) ([]Workspace, error) {
	if projectID == "" {
		return queryList(ctx, s.db, "SELECT "+workspaceColumns+" FROM workspaces ORDER BY name COLLATE NOCASE,id", scanWorkspace)
	}

	return queryList(ctx, s.db, "SELECT "+workspaceColumns+" FROM workspaces WHERE project_id = ? ORDER BY name COLLATE NOCASE,id", scanWorkspace, projectID)
}

func (s *Store) GetWorkspace(ctx context.Context, id string) (Workspace, error) {
	return getWorkspace(ctx, s.db, id)
}

func getWorkspace(ctx context.Context, db queryer, id string) (Workspace, error) {
	workspace, err := scanWorkspace(db.QueryRowContext(ctx, "SELECT "+workspaceColumns+" FROM workspaces WHERE id = ?", id))
	return workspace, scanError(err)
}

func findWorkspace(ctx context.Context, db queryer, projectID, path string) (Workspace, error) {
	workspace, err := scanWorkspace(db.QueryRowContext(ctx, "SELECT "+workspaceColumns+
		" FROM workspaces WHERE project_id IS ? AND path = ?", nullableProject(projectID), path))
	return workspace, scanError(err)
}

func (s *Store) CreateWorkspace(ctx context.Context, input WorkspaceInput) (Workspace, error) {
	path, err := canonicalFolder(input.Path)
	if err != nil {
		return Workspace{}, err
	}

	input.Path = path
	input, err = normalizeWorkspace(input)
	if err != nil {
		return Workspace{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Workspace{}, err
	}
	defer tx.Rollback()

	if err := requireProject(ctx, tx, input.ProjectID); err != nil {
		return Workspace{}, err
	}

	workspace, err := createWorkspace(ctx, tx, input)
	if err != nil {
		return Workspace{}, err
	}

	return workspace, tx.Commit()
}

func requireProject(ctx context.Context, db queryer, id string) error {
	if id == "" {
		return nil
	}

	var exists int
	return scanError(db.QueryRowContext(ctx, "SELECT 1 FROM projects WHERE id = ?", id).Scan(&exists))
}

func createWorkspace(ctx context.Context, tx *sql.Tx, input WorkspaceInput) (Workspace, error) {
	_, err := findWorkspace(ctx, tx, input.ProjectID, input.Path)
	switch {
	case err == nil:
		return Workspace{}, fmt.Errorf("%w: folder already registered", ErrConflict)
	case !errors.Is(err, ErrNotFound):
		return Workspace{}, err
	}

	return insertWorkspace(ctx, tx, input)
}

func ensureWorkspace(ctx context.Context, tx *sql.Tx, input WorkspaceInput) (Workspace, error) {
	workspace, err := findWorkspace(ctx, tx, input.ProjectID, input.Path)
	if !errors.Is(err, ErrNotFound) {
		return workspace, err
	}

	return insertWorkspace(ctx, tx, input)
}

func insertWorkspace(ctx context.Context, tx *sql.Tx, input WorkspaceInput) (Workspace, error) {
	id, err := newID()
	if err != nil {
		return Workspace{}, err
	}

	now := time.Now().UTC().UnixNano()
	return scanWorkspace(tx.QueryRowContext(ctx, `INSERT INTO workspaces
		(id, project_id, name, path, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?) RETURNING `+workspaceColumns,
		id, nullableProject(input.ProjectID), input.Name, input.Path, now, now))
}

func (s *Store) UpdateWorkspace(ctx context.Context, id string, input WorkspaceInput) (Workspace, error) {
	input, err := normalizeWorkspace(input)
	if err != nil {
		return Workspace{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Workspace{}, err
	}
	defer tx.Rollback()

	old, err := getWorkspace(ctx, tx, id)
	if err != nil {
		return Workspace{}, err
	}

	if err := validateWorkspaceChange(ctx, tx, old, &input); err != nil {
		return Workspace{}, err
	}

	workspace, err := scanWorkspace(tx.QueryRowContext(ctx, `UPDATE workspaces SET
		name = ?, project_id = ?, path = ?, updated_at = ? WHERE id = ? RETURNING `+workspaceColumns,
		input.Name, nullableProject(input.ProjectID), input.Path, time.Now().UTC().UnixNano(), id))
	if err != nil {
		return Workspace{}, scanError(err)
	}

	return workspace, tx.Commit()
}

func validateWorkspaceChange(ctx context.Context, tx *sql.Tx, old Workspace, input *WorkspaceInput) error {
	if input.Path == old.Path && input.ProjectID == old.ProjectID {
		return nil
	}

	path, err := canonicalFolder(input.Path)
	if err != nil {
		return err
	}

	input.Path = path

	var referenced bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM sessions WHERE workspace_id = ? UNION ALL SELECT 1 FROM team_runs WHERE workspace_id = ?)", old.ID, old.ID).Scan(&referenced); err != nil {
		return err
	}

	if referenced {
		return ErrAssociated
	}

	if err := requireProject(ctx, tx, input.ProjectID); err != nil {
		return err
	}

	existing, err := findWorkspace(ctx, tx, input.ProjectID, input.Path)
	switch {
	case err == nil && existing.ID != old.ID:
		return fmt.Errorf("%w: folder already registered", ErrConflict)
	case err != nil && !errors.Is(err, ErrNotFound):
		return err
	}

	return nil
}

func (s *Store) DeleteWorkspace(ctx context.Context, id string) error {
	return deleteGuarded(ctx, s.db, id, `DELETE FROM workspaces WHERE id = ? AND NOT EXISTS
		(SELECT 1 FROM sessions WHERE workspace_id = workspaces.id)
 AND NOT EXISTS (SELECT 1 FROM team_runs WHERE workspace_id=workspaces.id) RETURNING id`,
		"SELECT 1 FROM workspaces WHERE id = ?")
}

func scanWorkspace(row scanner) (Workspace, error) {
	var workspace Workspace
	var created, updated int64
	err := row.Scan(&workspace.ID, &workspace.ProjectID, &workspace.Name, &workspace.Path,
		&workspace.Legacy, &created, &updated)
	workspace.CreatedAt = timestamp(created)
	workspace.UpdatedAt = timestamp(updated)

	return workspace, err
}
