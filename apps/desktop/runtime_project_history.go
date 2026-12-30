package main

import "gauas.local/clawen/internal/chatstore"

func (r *Runtime) SearchProjectHistory(input chatstore.HistorySearchInput) (chatstore.HistorySearchResult, error) {
	service, err := r.ready()
	if err != nil {
		return chatstore.HistorySearchResult{}, err
	}
	return service.SearchProjectHistory(input)
}
