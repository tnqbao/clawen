package agentruntime

import (
	"errors"

	"gauas.local/clawen/internal/chatstore"
)

var ErrProjectMemory = errors.New("project memory changed or is unavailable; reload and try again")

func memoryError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, chatstore.ErrInvalid), errors.Is(err, chatstore.ErrConflict), errors.Is(err, chatstore.ErrNotFound):
		return ErrProjectMemory
	default:
		return ErrStorage
	}
}

func (s *Service) ListProjectMemory(projectID string) ([]chatstore.ProjectMemory, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()
	if s.closed {
		return nil, ErrClosed
	}
	ctx, cancel := operationContext()
	defer cancel()
	notes, err := s.store.ListProjectMemory(ctx, projectID)
	if notes == nil {
		notes = []chatstore.ProjectMemory{}
	}
	return notes, memoryError(err)
}

func (s *Service) SaveProjectMemory(input chatstore.ProjectMemoryInput) (chatstore.ProjectMemory, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()
	if s.closed {
		return chatstore.ProjectMemory{}, ErrClosed
	}
	s.runsMu.Lock()
	defer s.runsMu.Unlock()
	ctx, cancel := operationContext()
	defer cancel()
	note, err := s.store.SaveProjectMemory(ctx, input)
	if err == nil {
		s.contextCache.invalidate()
	}
	return note, memoryError(err)
}

func (s *Service) DeleteProjectMemory(projectID, id string, revision int64) error {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()
	if s.closed {
		return ErrClosed
	}
	s.runsMu.Lock()
	defer s.runsMu.Unlock()
	ctx, cancel := operationContext()
	defer cancel()
	err := s.store.DeleteProjectMemory(ctx, projectID, id, revision)
	if err == nil {
		s.contextCache.invalidate()
	}
	return memoryError(err)
}
