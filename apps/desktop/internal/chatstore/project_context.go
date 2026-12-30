package chatstore

import (
	"context"
	"strconv"
	"strings"
	"unicode/utf8"
)

const MaxContextSources = 3

type ContextRef struct {
	Kind     string `json:"kind"`
	ID       string `json:"id"`
	Revision string `json:"revision"`
	Query    string `json:"query,omitempty"`
}

type ContextPiece struct {
	ContextRef
	Title string `json:"title"`
	Body  string `json:"body"`
}

// ResolveProjectContext accepts only identifiers and reviewed revisions. The
// provider context is reconstructed from current, scoped SQLite records.
func (s *Store) ResolveProjectContext(ctx context.Context, projectID string, refs []ContextRef) ([]ContextPiece, error) {
	if projectID == "" || len(refs) == 0 || len(refs) > MaxContextSources {
		return nil, ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err := getProject(ctx, tx, projectID); err != nil {
		return nil, err
	}
	pieces := make([]ContextPiece, 0, len(refs))
	seen := make(map[string]bool, len(refs))
	for _, ref := range refs {
		key := ref.Kind + ":" + ref.ID
		if ref.ID == "" || ref.Revision == "" || seen[key] {
			return nil, ErrInvalid
		}
		seen[key] = true
		piece, err := resolveContextPiece(ctx, tx, projectID, ref)
		if err != nil {
			return nil, err
		}
		pieces = append(pieces, piece)
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return pieces, nil
}

func resolveContextPiece(ctx context.Context, db queryer, projectID string, ref ContextRef) (ContextPiece, error) {
	piece := ContextPiece{ContextRef: ref}
	switch ref.Kind {
	case "memory":
		if ref.Query != "" {
			return ContextPiece{}, ErrInvalid
		}
		note, err := getProjectMemory(ctx, db, projectID, ref.ID)
		if err != nil {
			return ContextPiece{}, err
		}
		if strconv.FormatInt(note.Revision, 10) != ref.Revision {
			return ContextPiece{}, ErrConflict
		}
		piece.Title, piece.Body = note.Title, note.Body
	case "message":
		query := strings.TrimSpace(ref.Query)
		if query == "" || !utf8.ValidString(query) || utf8.RuneCountInString(query) > HistorySearchQueryRunes {
			return ContextPiece{}, ErrInvalid
		}
		hit, body, err := readHistorySource(ctx, db, projectID, ref.ID)
		if err != nil {
			return ContextPiece{}, err
		}
		if hit.Revision != ref.Revision {
			return ContextPiece{}, ErrConflict
		}
		needle := foldHistoryText(strings.Join(strings.Fields(query), " "))
		if needle == "" {
			return ContextPiece{}, ErrInvalid
		}
		excerpt, ok := historyExcerpt(body, needle)
		if !ok {
			return ContextPiece{}, ErrConflict
		}
		piece.Title, piece.Body = hit.Title, excerpt
	default:
		return ContextPiece{}, ErrInvalid
	}
	return piece, nil
}
