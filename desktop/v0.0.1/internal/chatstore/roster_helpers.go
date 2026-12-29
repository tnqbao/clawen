package chatstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

const (
	maxNameBytes        = 128
	maxDescriptionBytes = 2048
	maxPurposeBytes     = 1024
	maxPersonaBytes     = 16 * 1024
)

type queryer interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func validText(value string, limit int) bool {
	return utf8.ValidString(value) && len(value) <= limit && !strings.ContainsRune(value, 0)
}

func validName(value string) bool {
	return strings.TrimSpace(value) != "" && validText(value, maxNameBytes) && !strings.ContainsAny(value, "\r\n")
}

func canonicalFolder(path string) (string, error) {
	if !filepath.IsAbs(path) || !validText(path, 32768) {
		return "", fmt.Errorf("%w: select an existing local folder", ErrInvalid)
	}

	resolved, err := filepath.EvalSymlinks(filepath.Clean(path))
	if err != nil {
		return "", fmt.Errorf("%w: select an existing local folder", ErrInvalid)
	}

	info, err := os.Stat(resolved)
	if err != nil || !info.IsDir() {
		return "", fmt.Errorf("%w: select an existing local folder", ErrInvalid)
	}

	return resolved, nil
}

type rowsQueryer interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func queryList[T any](ctx context.Context, db rowsQueryer, statement string, scan func(scanner) (T, error), args ...any) ([]T, error) {
	rows, err := db.QueryContext(ctx, statement, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	values := make([]T, 0)
	for rows.Next() {
		value, err := scan(rows)
		if err != nil {
			return nil, err
		}

		values = append(values, value)
	}

	return values, rows.Err()
}

func deleteGuarded(ctx context.Context, db *sql.DB, id, deleteSQL, existsSQL string) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var deleted string
	err = tx.QueryRowContext(ctx, deleteSQL, id).Scan(&deleted)
	switch {
	case err == nil:
		return tx.Commit()
	case !errors.Is(err, sql.ErrNoRows):
		return err
	}

	var exists int
	if err := tx.QueryRowContext(ctx, existsSQL, id).Scan(&exists); err != nil {
		return scanError(err)
	}

	return ErrAssociated
}

func nullableProject(id string) any {
	if id == "" {
		return nil
	}

	return id
}

func folderName(path string) string {
	name := filepath.Base(path)
	if validName(name) {
		return name
	}

	return "Local folder"
}
