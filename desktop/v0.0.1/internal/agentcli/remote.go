package agentcli

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"gauas.local/clawen/internal/workspacehost"
)

// RemoteRequest carries the durable scope recorded for the provider session.
// Local requests must use Prepare instead. The caller supplies a target loaded
// from the saved host store for an explicitly selected workspace.
var ErrRemoteStopUnconfirmed = errors.New("remote stop could not be confirmed; start a new conversation")

type RemoteRequest struct {
	Request
	ResumeScope string
}

// DiscoverRemoteProviders checks remote PATH without invoking either model.
// Remote auth and model catalog are intentionally unknown, not copied from the
// local user's provider configuration or catalog.
func (r *Registry) DiscoverRemoteProviders(ctx context.Context, target workspacehost.Target) ([]Provider, error) {
	discovered, err := target.Discover(ctx)
	if err != nil {
		return nil, err
	}

	r.mu.RLock()
	defer r.mu.RUnlock()

	providers := make([]Provider, 0, len(r.adapters))
	for _, a := range r.adapters {
		p := a.provider()
		p.Enabled = r.config(p.ID).Enabled
		p.AuthStatus = AuthNotChecked
		switch p.ID {
		case Codex:
			p.Installed = discovered.Codex
		case Claude:
			p.Installed = discovered.Claude
		}
		providers = append(providers, p)
	}
	return providers, nil
}

func validateRemoteRequest(target workspacehost.Target, req RemoteRequest) error {
	if err := target.ValidateResume(req.SessionID, req.ResumeScope); err != nil {
		return err
	}

	switch {
	case strings.TrimSpace(req.Prompt) == "", len(req.Prompt) > maxPromptBytes:
		return ErrInvalidRequest
	case req.WorkingDirectory != target.ProjectPath():
		return fmt.Errorf("%w: remote directory does not match selected workspace", ErrInvalidRequest)
	case req.SessionID != "" && !sessionIDPattern.MatchString(req.SessionID):
		return fmt.Errorf("%w: session ID must be a UUID", ErrInvalidRequest)
	case req.Model != "" || req.Effort != "":
		// Only default is safe until remote catalog is verified.
		return ErrModelOptions
	default:
		return nil
	}
}

// PrepareRemote freezes target and provider args. Existing restricted
// provider adapters remain the only source of CLI arguments. The prompt is
// written via stdin and never appears in transport argv. Cancelling stops the
// local transport; the remote helper has an independent hard duration bound.
// It is not proof that the remote provider has already exited.
func (r *Registry) PrepareRemote(target workspacehost.Target, req RemoteRequest) (RunFunc, error) {
	return r.prepareRemote(target, req, target.ProviderCommand)
}

func (r *Registry) prepareRemote(target workspacehost.Target, req RemoteRequest, plan func(string, []string) (workspacehost.Command, error)) (RunFunc, error) {
	if err := validateRemoteRequest(target, req); err != nil {
		return nil, err
	}

	a, err := r.find(req.Provider)
	if err != nil {
		return nil, err
	}

	r.mu.RLock()
	enabled := r.config(req.Provider).Enabled
	r.mu.RUnlock()

	if !enabled {
		return nil, ErrProviderDisabled
	}

	command, err := plan(a.provider().Executable, a.args(req.Request))
	if err != nil {
		return nil, err
	}

	return preparedProviderRun(command.Executable, command.Args, "", req.Request, a, true), nil
}

func preparedProviderRun(executable string, args []string, workingDirectory string, req Request, a adapter, remote bool) RunFunc {
	return func(ctx context.Context, emit func(Event)) error {
		state := &streamState{emit: emit, expectedSessionID: req.SessionID}
		err := runProcessIn(ctx, executable, args, workingDirectory, req.Prompt, a.parser(), state)
		if remote && ctx.Err() != nil {
			err = ErrRemoteStopUnconfirmed
		}
		state.finishTools(err)
		if err != nil {
			state.send(Event{Kind: Failed, Text: err.Error(), SessionID: state.sessionID})
			return err
		}
		state.send(state.completedEvent())
		return nil
	}
}
