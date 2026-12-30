package chatstore

import (
	"context"
	"database/sql"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxProjectMemory    = 100
	maxMemoryTitleBytes = 256
	maxMemoryBodyBytes  = 4096
)

var migrationProjectMemory = []string{
	`CREATE TABLE project_memory (
 id TEXT PRIMARY KEY NOT NULL,
 project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 title TEXT NOT NULL CHECK(length(CAST(title AS BLOB)) BETWEEN 1 AND 256),
 body TEXT NOT NULL CHECK(length(CAST(body AS BLOB)) BETWEEN 1 AND 4096),
 source_message_id TEXT NOT NULL DEFAULT '', source_session_id TEXT NOT NULL DEFAULT '', source_title TEXT NOT NULL DEFAULT '',
 revision INTEGER NOT NULL CHECK(revision>0), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
 )`,
	`CREATE INDEX project_memory_updated ON project_memory(project_id,updated_at DESC,id)`,
}

type ProjectMemory struct {
	ID              string    `json:"id"`
	ProjectID       string    `json:"projectId"`
	Title           string    `json:"title"`
	Body            string    `json:"body"`
	SourceMessageID string    `json:"sourceMessageId,omitempty"`
	SourceSessionID string    `json:"sourceSessionId,omitempty"`
	SourceTitle     string    `json:"sourceTitle,omitempty"`
	Revision        int64     `json:"revision"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

type ProjectMemoryInput struct {
	ID              string `json:"id,omitempty"`
	ProjectID       string `json:"projectId"`
	Title           string `json:"title"`
	Body            string `json:"body"`
	Revision        int64  `json:"revision"`
	SourceMessageID string `json:"sourceMessageId,omitempty"`
	SourceRevision  string `json:"sourceRevision,omitempty"`
}

const memoryColumns = `id,project_id,title,body,source_message_id,source_session_id,source_title,revision,created_at,updated_at`

func scanProjectMemory(row scanner) (ProjectMemory, error) {
	var note ProjectMemory
	var created, updated int64
	err := row.Scan(&note.ID, &note.ProjectID, &note.Title, &note.Body, &note.SourceMessageID, &note.SourceSessionID, &note.SourceTitle, &note.Revision, &created, &updated)
	if err != nil {
		return ProjectMemory{}, scanError(err)
	}
	note.CreatedAt, note.UpdatedAt = timestamp(created), timestamp(updated)
	return note, nil
}

func (s *Store) ListProjectMemory(ctx context.Context, projectID string) ([]ProjectMemory, error) {
	if _, err := s.GetProject(ctx, projectID); err != nil {
		return nil, err
	}
	return queryList(ctx, s.db, `SELECT `+memoryColumns+` FROM project_memory WHERE project_id=? ORDER BY updated_at DESC,id LIMIT ?`, scanProjectMemory, projectID, maxProjectMemory)
}

func getProjectMemory(ctx context.Context, db queryer, projectID, id string) (ProjectMemory, error) {
	return scanProjectMemory(db.QueryRowContext(ctx, `SELECT `+memoryColumns+` FROM project_memory WHERE project_id=? AND id=?`, projectID, id))
}

func validateMemoryInput(input ProjectMemoryInput) bool {
	return input.ProjectID != "" && input.Title != "" && input.Body != "" && utf8.ValidString(input.Title) && utf8.ValidString(input.Body) && len(input.Title) <= maxMemoryTitleBytes && len(input.Body) <= maxMemoryBodyBytes && ((input.ID == "" && input.Revision == 0) || (input.ID != "" && input.Revision > 0))
}

// SaveProjectMemory never derives or promotes facts automatically. The user
// explicitly supplies the note; any chat provenance is checked against its
// current project-scoped completed source and retained unchanged on edits.
func (s *Store) SaveProjectMemory(ctx context.Context, input ProjectMemoryInput) (ProjectMemory, error) {
	input.Title, input.Body = strings.TrimSpace(input.Title), strings.TrimSpace(input.Body)
	if !validateMemoryInput(input) {
		return ProjectMemory{}, ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ProjectMemory{}, err
	}
	defer tx.Rollback()
	if _, err := getProject(ctx, tx, input.ProjectID); err != nil {
		return ProjectMemory{}, err
	}
	now := time.Now().UTC().UnixNano()
	var note ProjectMemory
	if input.ID == "" {
		note, err = createProjectMemory(ctx, tx, input, now)
	} else {
		if input.SourceMessageID != "" || input.SourceRevision != "" {
			return ProjectMemory{}, ErrInvalid
		}
		note, err = scanProjectMemory(tx.QueryRowContext(ctx, `UPDATE project_memory SET title=?,body=?,revision=revision+1,updated_at=? WHERE project_id=? AND id=? AND revision=? RETURNING `+memoryColumns, input.Title, input.Body, now, input.ProjectID, input.ID, input.Revision))
	}
	if err != nil {
		return ProjectMemory{}, err
	}
	return note, tx.Commit()
}

func createProjectMemory(ctx context.Context, tx *sql.Tx, input ProjectMemoryInput, now int64) (ProjectMemory, error) {
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM project_memory WHERE project_id=?`, input.ProjectID).Scan(&count); err != nil {
		return ProjectMemory{}, err
	}
	if count >= maxProjectMemory {
		return ProjectMemory{}, ErrConflict
	}
	id, err := newID()
	if err != nil {
		return ProjectMemory{}, err
	}
	var source HistorySearchHit
	if input.SourceMessageID != "" {
		source, _, err = readHistorySource(ctx, tx, input.ProjectID, input.SourceMessageID)
		if err != nil {
			return ProjectMemory{}, err
		}
		if source.Revision != input.SourceRevision {
			return ProjectMemory{}, ErrConflict
		}
	} else if input.SourceRevision != "" {
		return ProjectMemory{}, ErrInvalid
	}
	return scanProjectMemory(tx.QueryRowContext(ctx, `INSERT INTO project_memory (`+memoryColumns+`) VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING `+memoryColumns, id, input.ProjectID, input.Title, input.Body, source.MessageID, source.SessionID, source.Title, 1, now, now))
}

func (s *Store) DeleteProjectMemory(ctx context.Context, projectID, id string, revision int64) error {
	if projectID == "" || id == "" || revision <= 0 {
		return ErrInvalid
	}
	result, err := s.db.ExecContext(ctx, `DELETE FROM project_memory WHERE project_id=? AND id=? AND revision=?`, projectID, id, revision)
	if err != nil {
		return err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed != 1 {
		return ErrNotFound
	}
	return nil
}
