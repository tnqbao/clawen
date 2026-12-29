package chatstore

import (
	"context"
	"fmt"
	"strings"
	"time"
)

const projectColumns = `id, name, description, root_dir, created_at, updated_at`

func normalizeProject(input ProjectInput) (ProjectInput, error) {
	input.Name = strings.TrimSpace(input.Name)
	input.Description = strings.TrimSpace(input.Description)
	if !validName(input.Name) || !validText(input.Description, maxDescriptionBytes) {
		return ProjectInput{}, fmt.Errorf("%w: invalid project name or description", ErrInvalid)
	}

	return input, nil
}

func (s *Store) ListProjects(ctx context.Context) ([]Project, error) {
	return queryList(ctx, s.db, "SELECT "+projectColumns+" FROM projects ORDER BY name COLLATE NOCASE, id", scanProject)
}

func (s *Store) GetProject(ctx context.Context, id string) (Project, error) {
	return getProject(ctx, s.db, id)
}

func getProject(ctx context.Context, db queryer, id string) (Project, error) {
	project, err := scanProject(db.QueryRowContext(ctx, "SELECT "+projectColumns+" FROM projects WHERE id = ?", id))
	return project, scanError(err)
}

func (s *Store) CreateProject(ctx context.Context, input ProjectInput) (Project, error) {
	input, err := normalizeProject(input)
	if err != nil {
		return Project{}, err
	}

	input.RootDir, err = canonicalFolder(input.RootDir)
	if err != nil {
		return Project{}, err
	}

	if !safeProjectPath(input.RootDir) {
		return Project{}, fmt.Errorf("%w: choose a normal project folder, not hidden or credential directories", ErrInvalid)
	}

	id, err := newID()
	if err != nil {
		return Project{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Project{}, err
	}
	defer tx.Rollback()

	now := time.Now().UTC().UnixNano()
	project, err := scanProject(tx.QueryRowContext(ctx, `INSERT INTO projects
		(id,name,description,root_dir,created_at,updated_at)
		VALUES (?, ?, ?, ?, ?, ?) RETURNING `+projectColumns,
		id, input.Name, input.Description, input.RootDir, now, now))
	if err != nil {
		return Project{}, err
	}

	if _, err := ensureWorkspace(ctx, tx, WorkspaceInput{
		Name: folderName(input.RootDir), ProjectID: id, Path: input.RootDir,
	}); err != nil {
		return Project{}, err
	}

	return project, tx.Commit()
}

func (s *Store) UpdateProject(ctx context.Context, id string, input ProjectInput) (Project, error) {
	input, err := normalizeProject(input)
	if err != nil {
		return Project{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Project{}, err
	}
	defer tx.Rollback()

	old, err := getProject(ctx, tx, id)
	if err != nil {
		return Project{}, err
	}

	if input.RootDir != old.RootDir {
		input.RootDir, err = canonicalFolder(input.RootDir)
		if err != nil {
			return Project{}, err
		}

		if !safeProjectPath(input.RootDir) {
			return Project{}, fmt.Errorf("%w: choose a normal project folder, not hidden or credential directories", ErrInvalid)
		}

		if _, err := ensureWorkspace(ctx, tx, WorkspaceInput{
			Name: folderName(input.RootDir), ProjectID: id, Path: input.RootDir,
		}); err != nil {
			return Project{}, err
		}
	}

	project, err := scanProject(tx.QueryRowContext(ctx, `UPDATE projects
		SET name = ?, description = ?, root_dir = ?, updated_at = ?
		WHERE id = ? RETURNING `+projectColumns,
		input.Name, input.Description, input.RootDir, time.Now().UTC().UnixNano(), id))
	if err != nil {
		return Project{}, scanError(err)
	}

	return project, tx.Commit()
}

func (s *Store) DeleteProject(ctx context.Context, id string) error {
	return deleteGuarded(ctx, s.db, id, `DELETE FROM projects WHERE id = ? AND NOT EXISTS
		(SELECT 1 FROM workspaces WHERE project_id = projects.id) RETURNING id`,
		"SELECT 1 FROM projects WHERE id = ?")
}

func scanProject(row scanner) (Project, error) {
	var project Project
	var created, updated int64
	err := row.Scan(&project.ID, &project.Name, &project.Description, &project.RootDir, &created, &updated)
	project.CreatedAt = timestamp(created)
	project.UpdatedAt = timestamp(updated)

	return project, err
}
