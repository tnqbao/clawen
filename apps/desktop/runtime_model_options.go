package main

import (
	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
)

func (r *Runtime) ListProviderModelCapabilities(provider string) (agentcli.ModelCapabilities, error) {
	service, err := r.ready()
	if err != nil {
		return agentcli.ModelCapabilities{}, err
	}
	return service.ListProviderModelCapabilities(provider)
}

func (r *Runtime) SetSessionModelOptions(sessionID, model, effort string) (chatstore.Session, error) {
	service, err := r.ready()
	if err != nil {
		return chatstore.Session{}, err
	}
	return service.SetSessionModelOptions(sessionID, model, effort)
}
