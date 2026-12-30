package main

import (
	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/chatstore"
)

func (r *Runtime) ListProjectMemory(projectID string) ([]chatstore.ProjectMemory, error) {
	s, err := r.ready()
	if err != nil {
		return nil, err
	}
	return s.ListProjectMemory(projectID)
}
func (r *Runtime) SaveProjectMemory(input chatstore.ProjectMemoryInput) (chatstore.ProjectMemory, error) {
	s, err := r.ready()
	if err != nil {
		return chatstore.ProjectMemory{}, err
	}
	return s.SaveProjectMemory(input)
}
func (r *Runtime) DeleteProjectMemory(projectID, id string, revision int64) error {
	s, err := r.ready()
	if err != nil {
		return err
	}
	return s.DeleteProjectMemory(projectID, id, revision)
}
func (r *Runtime) SendWithContext(sessionID, prompt string, refs []chatstore.ContextRef) (chatstore.Turn, error) {
	s, err := r.ready()
	if err != nil {
		return chatstore.Turn{}, err
	}
	return s.SendWithContext(sessionID, prompt, refs)
}
func (r *Runtime) ContextCacheStats() (agentruntime.ContextCacheStats, error) {
	s, err := r.ready()
	if err != nil {
		return agentruntime.ContextCacheStats{}, err
	}
	return s.ContextCacheStats(), nil
}
