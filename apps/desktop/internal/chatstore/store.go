package chatstore

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// Store owns a SQLite connection pool. One connection serializes writes without
// holding application locks around database operations.
type Store struct {
	db *sql.DB
}

// Open creates or opens a private database, applies migrations and enables WAL.
// Call RecoverInterrupted on startup only when no other application instance is
// running turns against this database.
func Open(ctx context.Context, path string) (*Store, error) {
	if strings.TrimSpace(path) == "" {
		return nil, fmt.Errorf("%w: database path required", ErrInvalid)
	}

	absolute, err := filepath.Abs(path)
	if err != nil {
		return nil, fmt.Errorf("resolve database path: %w", err)
	}

	if err := prepareFile(absolute); err != nil {
		return nil, err
	}

	db, err := sql.Open("sqlite", connectionURI(absolute))
	if err != nil {
		return nil, fmt.Errorf("open chat database: %w", err)
	}

	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	store := &Store{db: db}
	if err := store.initialize(ctx); err != nil {
		_ = db.Close()

		return nil, err
	}

	return store, nil
}

func prepareFile(path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("create database directory: %w", err)
	}

	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err == nil {
		return file.Close()
	}

	if !errors.Is(err, os.ErrExist) {
		return fmt.Errorf("create database file: %w", err)
	}

	info, err := os.Lstat(path)
	if err != nil {
		return fmt.Errorf("inspect database file: %w", err)
	}

	if !info.Mode().IsRegular() {
		return fmt.Errorf("%w: database path must be a regular file", ErrInvalid)
	}

	// Windows relies on inherited ACLs from the user's application data
	// directory. POSIX permissions protect the existing database and WAL.
	if runtime.GOOS == "windows" {
		return nil
	}

	if err := os.Chmod(path, 0o600); err != nil {
		return fmt.Errorf("protect database file: %w", err)
	}

	return nil
}

func connectionURI(path string) string {
	path = filepath.ToSlash(path)
	if runtime.GOOS == "windows" && !strings.HasPrefix(path, "/") {
		path = "/" + path
	}

	uri := url.URL{Scheme: "file", Path: path}
	query := uri.Query()
	query.Add("_pragma", "busy_timeout(5000)")
	query.Add("_pragma", "foreign_keys(1)")
	query.Set("_txlock", "immediate")
	uri.RawQuery = query.Encode()

	return uri.String()
}

func (s *Store) initialize(ctx context.Context) error {
	if err := s.db.PingContext(ctx); err != nil {
		return fmt.Errorf("connect chat database: %w", err)
	}

	if _, err := s.db.ExecContext(ctx, "PRAGMA journal_mode = WAL"); err != nil {
		return fmt.Errorf("enable write-ahead logging: %w", err)
	}

	return s.migrate(ctx)
}

func (s *Store) Close() error {
	return s.db.Close()
}

func newID() (string, error) {
	var bytes [16]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		return "", fmt.Errorf("generate record ID: %w", err)
	}

	return hex.EncodeToString(bytes[:]), nil
}

func timestamp(value int64) time.Time {
	return time.Unix(0, value).UTC()
}

type scanner interface {
	Scan(dest ...any) error
}

func scanError(err error) error {
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}

	return err
}
