package agentruntime

import (
	"context"
	"errors"
	"strings"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/tokenusage"
)

const (
	providerFailure = "Agent CLI failed. Check its installation, authentication and configuration."
	responseLimit   = "Agent response exceeded the local size limit."
	runExpired      = "Agent reached the maximum run duration."
	persistenceLost = "Could not save the agent response to local history."
)

type runState struct {
	bytes     int
	failure   string
	tools     map[string]agentcli.Event
	toolOrder []string
	usage     *tokenusage.Totals
}

func (s *Service) execute(
	ctx context.Context,
	stop context.CancelFunc,
	session chatstore.Session,
	turn chatstore.Turn,
	run agentcli.RunFunc,
) {
	defer s.wg.Done()
	defer stop()

	base := Event{
		AgentID: session.AgentID, SessionID: session.ID, TurnID: turn.ID,
	}

	s.emit(statusEvent(base, chatstore.StatusRunning, ""))

	state := runState{}
	err := run(ctx, func(event agentcli.Event) {
		if state.failure != "" || ctx.Err() != nil {
			return
		}

		switch event.Kind {
		case agentcli.TextDelta:
			state.failure = s.persistDelta(base, event.Text, &state)
		case agentcli.SessionStarted:
			state.failure = s.persistProviderSession(turn.ID, event.SessionID)
		case agentcli.ToolActivity:
			state.failure = state.forwardTool(s, base, event, true)
		case agentcli.Completed:
			if event.Usage.Valid() {
				state.usage = event.Usage
			}
		}

		if state.failure != "" {
			stop()
		}
	})

	s.finish(ctx, base, &state, err)
}

func (s *Service) persistDelta(base Event, delta string, state *runState) string {
	if delta == "" {
		return ""
	}

	delta = strings.ToValidUTF8(delta, "\uFFFD")
	if len(delta) > MaxResponseBytes-state.bytes {
		return responseLimit
	}

	ctx, cancel := operationContext()
	defer cancel()

	if err := s.store.AppendAssistant(ctx, base.TurnID, delta); err != nil {
		return persistenceLost
	}

	state.bytes += len(delta)
	base.Kind = EventDelta
	base.Delta = delta
	s.emit(base)

	return ""
}

func (s *Service) persistProviderSession(turnID, providerSessionID string) string {
	if providerSessionID == "" {
		return ""
	}

	ctx, cancel := operationContext()
	defer cancel()

	switch err := s.store.SaveProviderSession(ctx, turnID, providerSessionID); {
	case errors.Is(err, chatstore.ErrProviderSessionOwned):
		return chatstore.ErrProviderSessionOwned.Error()
	case err != nil:
		return persistenceLost
	}

	return ""
}

func finalStatus(ctx context.Context, failure string, runErr error) (chatstore.Status, string) {
	switch {
	case failure != "":
		return chatstore.StatusFailed, failure
	case errors.Is(runErr, agentcli.ErrRemoteStopUnconfirmed):
		return chatstore.StatusInterrupted, agentcli.ErrRemoteStopUnconfirmed.Error()
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		return chatstore.StatusFailed, runExpired
	case errors.Is(ctx.Err(), context.Canceled):
		return chatstore.StatusCancelled, ""
	case errors.Is(runErr, agentcli.ErrOutputLimit):
		return chatstore.StatusFailed, responseLimit
	case errors.Is(runErr, agentcli.ErrProviderNotInstalled):
		return chatstore.StatusFailed, ErrNotInstalled.Error()
	case errors.Is(runErr, agentcli.ErrCLIStart):
		return chatstore.StatusFailed, agentcli.ErrCLIStart.Error()
	case errors.Is(runErr, agentcli.ErrCLIAuth):
		return chatstore.StatusFailed, agentcli.ErrCLIAuth.Error()
	case errors.Is(runErr, agentcli.ErrCLIArguments):
		return chatstore.StatusFailed, agentcli.ErrCLIArguments.Error()
	case errors.Is(runErr, agentcli.ErrCLITrust):
		return chatstore.StatusFailed, agentcli.ErrCLITrust.Error()
	case errors.Is(runErr, agentcli.ErrCLIQuota):
		return chatstore.StatusFailed, agentcli.ErrCLIQuota.Error()
	case errors.Is(runErr, agentcli.ErrCLINetwork):
		return chatstore.StatusFailed, agentcli.ErrCLINetwork.Error()
	case errors.Is(runErr, agentcli.ErrInvalidStream):
		return chatstore.StatusFailed, "The CLI returned an incomplete or unsupported response. Check its version."
	case runErr != nil:
		return chatstore.StatusFailed, providerFailure
	default:
		return chatstore.StatusCompleted, ""
	}
}

func statusEvent(base Event, status chatstore.Status, message string) Event {
	base.Kind = EventStatus
	base.Status = status
	base.Error = message
	return base
}

func (s *Service) finish(ctx context.Context, base Event, state *runState, runErr error) {
	// Linearize cancellation with final persistence. A racing Stop before this
	// lock wins; after it the durable terminal state owns the result.
	s.runsMu.Lock()

	status, message := finalStatus(ctx, state.failure, runErr)

	writeCtx, cancel := operationContext()
	if status != chatstore.StatusCompleted {
		state.usage = nil
	}
	err := s.store.FinishTurnWithUsage(writeCtx, base.TurnID, status, message, state.usage)
	cancel()

	delete(s.runs, base.SessionID)
	s.runsMu.Unlock()

	state.closeTools(s, base, status)

	if err != nil {
		// A storage failure cannot be advertised as a durable terminal state.
		// Recovery marks stale running turns interrupted at the next startup.
		base.Kind = EventError
		base.Error = persistenceLost
		s.emit(base)
		return
	}

	s.emit(statusEvent(base, status, message))
}
