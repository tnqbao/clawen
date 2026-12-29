package agentruntime

import (
	"context"
	"strconv"
	"strings"
	"time"

	"gauas.local/clawen/internal/toolaction"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
)

func validToolEvent(event agentcli.Event) bool {
	suffix, valid := strings.CutPrefix(event.ToolID, "tool-")
	number, err := strconv.Atoi(suffix)

	if !valid || err != nil || number < 1 || number > 1024 || strconv.Itoa(number) != suffix {
		return false
	}

	switch event.ToolCategory {
	case agentcli.ToolCommand, agentcli.ToolFile, agentcli.ToolSearch,
		agentcli.ToolWeb, agentcli.ToolMCP, agentcli.ToolOther:
	default:
		return false
	}

	switch event.ToolStatus {
	case agentcli.ToolRunning, agentcli.ToolCompleted, agentcli.ToolFailed, agentcli.ToolCancelled:
		return true
	default:
		return false
	}
}

func (state *runState) forwardTool(service *Service, base Event, event agentcli.Event, persist bool) string {
	if !validToolEvent(event) {
		return ""
	}

	previous, exists := state.tools[event.ToolID]
	if !toolaction.Valid(event.ToolAction) {
		event.ToolAction = toolaction.Generic
	}
	if exists {
		if previous.ToolAction != toolaction.Generic {
			event.ToolAction = previous.ToolAction
		}
		event.StartedAt = previous.StartedAt
		event.ToolDetails = toolaction.MergeDetails(previous.ToolDetails, event.ToolDetails)
	} else if !toolaction.ValidDetails(event.ToolDetails) {
		event.ToolDetails = nil
	}
	if event.StartedAt <= 0 {
		event.StartedAt = time.Now().UnixMilli()
	}
	if event.UpdatedAt < event.StartedAt {
		event.UpdatedAt = time.Now().UnixMilli()
	}
	event.UpdatedAt = max(event.StartedAt, event.UpdatedAt)
	if exists && (previous.ToolCategory != event.ToolCategory ||
		previous.ToolStatus == event.ToolStatus || previous.ToolStatus != agentcli.ToolRunning) {
		return ""
	}

	if persist {
		if err := service.persistTool(base.TurnID, event); err != nil {
			return persistenceLost
		}
	}

	if !exists {
		if state.tools == nil {
			state.tools = make(map[string]agentcli.Event)
		}

		state.toolOrder = append(state.toolOrder, event.ToolID)
	}

	state.tools[event.ToolID] = event

	base.Kind = EventTool
	base.ToolID = event.ToolID
	base.ToolCategory = event.ToolCategory
	base.ToolStatus = event.ToolStatus
	base.ToolAction = event.ToolAction
	base.ToolDetails = event.ToolDetails
	base.StartedAt = event.StartedAt
	base.UpdatedAt = event.UpdatedAt
	service.emit(base)
	return ""
}

func (state *runState) closeTools(service *Service, base Event, status chatstore.Status) {
	toolStatus := agentcli.ToolFailed
	if status == chatstore.StatusCancelled {
		toolStatus = agentcli.ToolCancelled
	}

	for _, id := range state.toolOrder {
		tool := state.tools[id]
		if tool.ToolStatus != agentcli.ToolRunning {
			continue
		}

		tool.ToolStatus = toolStatus
		tool.UpdatedAt = time.Now().UnixMilli()
		state.forwardTool(service, base, tool, false)
	}
}

// activityStore is implemented by the persisted chat store. Keeping this
// capability separate also permits deterministic CLI-only runtime tests.
type activityStore interface {
	SaveToolActivity(context.Context, string, string, string, string, string, int64, int64, ...*toolaction.Details) error
	ListToolActivity(context.Context, string) ([]chatstore.ToolActivity, error)
}

func (s *Service) persistTool(turnID string, event agentcli.Event) error {
	store, ok := s.store.(activityStore)
	if !ok {
		return nil
	}

	ctx, cancel := operationContext()
	defer cancel()

	return store.SaveToolActivity(ctx, turnID, event.ToolID,
		string(event.ToolCategory), string(event.ToolStatus), string(event.ToolAction), event.StartedAt, event.UpdatedAt, event.ToolDetails)
}

func (s *Service) ListToolActivity(sessionID string) ([]chatstore.ToolActivity, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()

	if s.closed {
		return nil, ErrClosed
	}

	if strings.TrimSpace(sessionID) == "" {
		return nil, ErrSession
	}

	store, ok := s.store.(activityStore)
	if !ok {
		return nil, ErrStorage
	}

	ctx, cancel := operationContext()
	defer cancel()

	items, err := store.ListToolActivity(ctx, sessionID)
	if err != nil {
		return nil, ErrStorage
	}

	if items == nil {
		items = []chatstore.ToolActivity{}
	}

	return items, nil
}
