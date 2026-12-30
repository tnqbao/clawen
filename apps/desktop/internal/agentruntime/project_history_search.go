package agentruntime

import (
	"errors"

	"gauas.local/clawen/internal/chatstore"
)

var ErrHistorySearchInput = errors.New("select a project and enter a search of at most 128 characters")

func (s *Service) SearchProjectHistory(input chatstore.HistorySearchInput) (chatstore.HistorySearchResult, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()
	if s.closed {
		return chatstore.HistorySearchResult{}, ErrClosed
	}
	ctx, cancel := operationContext()
	defer cancel()
	value, err := s.store.SearchProjectHistory(ctx, input)
	switch {
	case err == nil:
		return value, nil
	case errors.Is(err, chatstore.ErrInvalid), errors.Is(err, chatstore.ErrNotFound):
		return chatstore.HistorySearchResult{}, ErrHistorySearchInput
	default:
		return chatstore.HistorySearchResult{}, ErrStorage
	}
}
