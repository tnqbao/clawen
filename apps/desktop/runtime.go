package main

import (
	"context"
	"errors"
	"log"
	"sync"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/appdata"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
	"gauas.local/clawen/internal/teamruntime"
	"gauas.local/clawen/internal/terminal"

	wailsruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

const runEventTopic = "clawen:run-event"

var errRuntimeUnavailable = errors.New("agent runtime unavailable; check Clawen's local data directory")

// Runtime is the desktop Wails binding. Provider and SQLite logic lives in
// internal packages, not in the WebView or application lifecycle.
type Runtime struct {
	mu                  sync.RWMutex
	ctx                 context.Context
	service             *agentruntime.Service
	team                *teamruntime.Service
	teamStore           *chatstore.Store
	registry            *agentcli.Registry
	pickedProviderPaths map[agentcli.ProviderID]string
	data                *appdata.Directory
	startupErr          error
	terminals           *terminal.Manager
	pickedWorkspaces    map[string]struct{}
}

func (r *Runtime) startup(ctx context.Context) {
	r.mu.Lock()
	defer r.mu.Unlock()

	r.ctx = ctx

	data, err := appdata.Open()
	if err != nil {
		r.failStartup(err)
		return
	}

	registry, err := agentcli.OpenRegistry(data.ProviderSettingsPath)
	if err != nil {
		data.Close()
		r.failStartup(err)
		return
	}

	store, err := chatstore.Open(ctx, data.DatabasePath)
	if err != nil {
		data.Close()
		r.failStartup(err)
		return
	}

	service, err := agentruntime.NewWithPersonalFolder(store, registry, func(event agentruntime.Event) {
		wailsruntime.EventsEmit(ctx, runEventTopic, event)
	}, data.PersonalFolder)
	if err != nil {
		store.Close()
		data.Close()
		r.failStartup(err)
		return
	}

	service.ConfigureRemote(r.resolveRemoteWorkspaceTarget)

	team, err := teamruntime.New(store, service, func(event teamdomain.Event) {
		wailsruntime.EventsEmit(ctx, teamEventTopic, event)
	})
	if err != nil {
		service.Close()
		data.Close()
		r.failStartup(err)
		return
	}
	r.team = team
	r.teamStore = store

	r.data = data
	r.service = service
	r.registry = registry
	r.pickedProviderPaths = make(map[agentcli.ProviderID]string)
	r.terminals = terminal.NewManager(func(event terminal.Event) {
		wailsruntime.EventsEmit(ctx, terminalEventTopic, event)
	})
	r.pickedWorkspaces = make(map[string]struct{})
}

func (r *Runtime) failStartup(err error) {
	r.startupErr = errRuntimeUnavailable
	switch {
	case errors.Is(err, appdata.ErrInUse):
		r.startupErr = appdata.ErrInUse
	case errors.Is(err, agentcli.ErrProviderSettings):
		r.startupErr = agentcli.ErrProviderSettings
	}

	// Avoid logging SQL, paths, prompts, provider stderr, or credentials.
	log.Printf("Clawen agent runtime startup: %s", r.startupErr)
}

func (r *Runtime) ready() (*agentruntime.Service, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	if r.startupErr != nil {
		return nil, r.startupErr
	}

	if r.service == nil {
		return nil, errRuntimeUnavailable
	}

	return r.service, nil
}

func (r *Runtime) shutdown(context.Context) {
	r.mu.Lock()
	service, data, terminals, team := r.service, r.data, r.terminals, r.team
	r.team = nil
	r.teamStore = nil
	r.service, r.data, r.ctx, r.terminals = nil, nil, nil, nil
	r.pickedWorkspaces = nil
	r.registry = nil
	r.pickedProviderPaths = nil
	r.mu.Unlock()

	if terminals != nil {
		if err := terminals.Shutdown(); err != nil {
			log.Print("Clawen local terminal shutdown failed")
		}
	}

	if team != nil {
		team.Close()
	}

	if service != nil {
		if err := service.Close(); err != nil {
			log.Print("Clawen conversation store close failed")
		}
	}

	if data != nil {
		if err := data.Close(); err != nil {
			log.Print("Clawen data lock release failed")
		}
	}
}

func (r *Runtime) restoreWindow() {
	r.mu.RLock()
	defer r.mu.RUnlock()

	if r.ctx != nil {
		wailsruntime.WindowUnminimise(r.ctx)
		wailsruntime.WindowShow(r.ctx)
	}
}

func (r *Runtime) ListProviders() ([]agentruntime.ProviderInfo, error) {
	service, err := r.ready()
	if err != nil {
		return nil, err
	}

	return service.ListProviders()
}

func (r *Runtime) ListSessions(agentID string) ([]chatstore.Session, error) {
	service, err := r.ready()
	if err != nil {
		return nil, err
	}

	return service.ListSessions(agentID)
}

func (r *Runtime) ListMessages(sessionID string) ([]chatstore.Message, error) {
	service, err := r.ready()
	if err != nil {
		return nil, err
	}

	return service.ListMessages(sessionID)
}

func (r *Runtime) CreateSession(input chatstore.SessionInput) (chatstore.Session, error) {
	service, err := r.ready()
	if err != nil {
		return chatstore.Session{}, err
	}

	if input.WorkspaceID == "" && input.WorkingDir != "" {
		input.WorkingDir, err = r.approvedFolder(input.WorkingDir)
		if err != nil {
			return chatstore.Session{}, err
		}
	}

	return service.CreateSession(input)
}

func (r *Runtime) PickWorkspace() (string, error) {
	r.mu.RLock()
	ctx := r.ctx
	r.mu.RUnlock()

	if ctx == nil {
		return "", errRuntimeUnavailable
	}

	home, _ := terminalHome()
	path, err := wailsruntime.OpenDirectoryDialog(ctx, wailsruntime.OpenDialogOptions{
		Title:            "Choose a local workspace",
		DefaultDirectory: home,
	})
	if err != nil {
		return "", errors.New("could not open workspace picker")
	}

	if path == "" {
		return "", nil
	}

	workspace, err := agentruntime.Workspace(path)
	if err != nil {
		return "", err
	}

	r.mu.Lock()
	defer r.mu.Unlock()

	if r.ctx == nil || r.pickedWorkspaces == nil {
		return "", errRuntimeUnavailable
	}

	r.pickedWorkspaces[workspace] = struct{}{}
	return workspace, nil
}

func (r *Runtime) Send(sessionID, prompt string) (chatstore.Turn, error) {
	service, err := r.ready()
	if err != nil {
		return chatstore.Turn{}, err
	}

	return service.Send(sessionID, prompt)
}

func (r *Runtime) Cancel(sessionID string) error {
	service, err := r.ready()
	if err != nil {
		return err
	}

	return service.CancelChat(sessionID)
}
