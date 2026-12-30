package main

import (
	"context"
	"errors"

	"gauas.local/clawen/internal/agentcli"

	wailsruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

var errProviderNotPicked = errors.New("choose this CLI executable using the native file picker")

func (r *Runtime) ListProviderSettings() ([]agentcli.ProviderSetting, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	if r.registry == nil {
		return nil, errRuntimeUnavailable
	}

	return r.registry.ListSettings(), nil
}

// CheckProviderAuthentication runs only in response to the explicit settings
// action. The selected local CLI reports status; no model request is sent.
func (r *Runtime) CheckProviderAuthentication(id string) (agentcli.ProviderSetting, error) {
	r.mu.RLock()
	registry, ctx := r.registry, r.ctx
	r.mu.RUnlock()

	if registry == nil {
		return agentcli.ProviderSetting{}, errRuntimeUnavailable
	}

	if ctx == nil {
		ctx = context.Background()
	}

	return registry.CheckAuthentication(ctx, agentcli.ProviderID(id))
}

func (r *Runtime) ConfigureProvider(input agentcli.ProviderConfig) (agentcli.ProviderSetting, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	if r.registry == nil {
		return agentcli.ProviderSetting{}, errRuntimeUnavailable
	}

	current, err := r.registry.ConfiguredPath(input.ID)
	if err != nil {
		return agentcli.ProviderSetting{}, err
	}

	if input.ExecutablePath != "" && input.ExecutablePath != current &&
		input.ExecutablePath != r.pickedProviderPaths[input.ID] {
		return agentcli.ProviderSetting{}, errProviderNotPicked
	}

	setting, err := r.registry.Configure(input)
	if err != nil {
		return agentcli.ProviderSetting{}, err
	}

	delete(r.pickedProviderPaths, input.ID)
	return setting, nil
}

func (r *Runtime) PickProviderExecutable(id string) (string, error) {
	r.mu.RLock()
	ctx, registry := r.ctx, r.registry
	r.mu.RUnlock()

	if ctx == nil || registry == nil {
		return "", errRuntimeUnavailable
	}

	provider := agentcli.ProviderID(id)
	if _, err := registry.ConfiguredPath(provider); err != nil {
		return "", err
	}

	path, err := wailsruntime.OpenFileDialog(ctx, wailsruntime.OpenDialogOptions{
		Title: "Choose the local " + id + " executable",
	})
	if err != nil {
		return "", errors.New("could not open provider executable picker")
	}

	if path == "" {
		return "", nil
	}

	canonical, err := registry.ValidateExecutable(provider, path)
	if err != nil {
		return "", err
	}

	r.mu.Lock()
	defer r.mu.Unlock()

	if r.ctx == nil || r.registry != registry || r.pickedProviderPaths == nil {
		return "", errRuntimeUnavailable
	}

	r.pickedProviderPaths[provider] = canonical
	return canonical, nil
}
