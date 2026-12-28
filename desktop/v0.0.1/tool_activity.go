package main

import "gauas.local/clawen/internal/chatstore"

func (r *Runtime) ListToolActivity(sessionID string) ([]chatstore.ToolActivity, error) {
	service, err := r.ready()
	if err != nil {
		return nil, err
	}

	return service.ListToolActivity(sessionID)
}
