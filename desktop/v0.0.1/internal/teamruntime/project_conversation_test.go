package teamruntime

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
)

func TestProjectConversationAnswersWithOneProviderCall(t *testing.T) {
	ctx := context.Background()
	f := newCoordinatorFixture(t)
	f.registry.plan = `{"version":3,"answer":"Actual coordinator answer.","tasks":[]}`
	input := f.request(f.codeChat, true)
	input.ConversationReply = true
	request, err := f.team.RequestProjectPlan(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	inference := awaitStart(t, f.registry.starts)
	if !strings.Contains(inference.Prompt, "version:3") || !strings.Contains(inference.Prompt, "answer the user yourself") {
		t.Fatal("coordinator did not receive answer-or-delegate contract")
	}
	result := f.collectRequest(t, request.ID)
	if result.Snapshot != nil || !result.Request.NoDelegation || !result.Request.AnswerCommitted || result.Request.Status != teamdomain.Completed {
		t.Fatal(result)
	}
	if again, err := f.team.CollectPlan(ctx, request.ID); err != nil || !again.Request.AnswerCommitted {
		t.Fatal(again, err)
	}
	if err := f.store.CommitCoordinatorReply(ctx, chatstore.CoordinatorReply{SourceSessionID: f.codeChat.ID, PlannerSessionID: request.SessionID, PlannerTurnID: request.TurnID, SourceUpdatedAt: f.codeChat.UpdatedAt, Goal: input.Goal, Answer: "Actual coordinator answer."}); err != nil {
		t.Fatal("idempotent collection", err)
	}
	messages, err := f.store.ListMessages(ctx, f.codeChat.ID)
	if err != nil || len(messages) != 2 || messages[0].Content != input.Goal || messages[1].Content != "Actual coordinator answer." || messages[1].Status != chatstore.StatusCompleted {
		t.Fatal(messages, err)
	}
	source, err := f.store.GetSession(ctx, f.codeChat.ID)
	if err != nil || source.ProviderSessionID != "" || source.TeamManaged || source.Status != chatstore.StatusCompleted {
		t.Fatal(source, err)
	}
	select {
	case extra := <-f.registry.starts:
		t.Fatal("unexpected second provider call", extra)
	default:
	}
	// The next automatic turn sees the real previous user/assistant pair.
	request, err = f.team.RequestProjectPlan(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	inference = awaitStart(t, f.registry.starts)
	if !strings.Contains(inference.Prompt, "Actual coordinator answer.") {
		t.Fatal("source history missing from subsequent decision")
	}
	if result := f.collectRequest(t, request.ID); !result.Request.AnswerCommitted {
		t.Fatal(result)
	}
	// Switching to ordinary chat starts a fresh provider continuation rather
	// than resuming an older context that cannot know the projected replies.
	if _, err := f.runtime.Send(f.codeChat.ID, "Continue directly"); err != nil {
		t.Fatal(err)
	}
	direct := awaitStart(t, f.registry.starts)
	if direct.SessionID != "" || !strings.Contains(direct.Prompt, "Actual coordinator answer.") {
		t.Fatal("project reply omitted when switching to direct continuation")
	}
	f.registry.controls[direct.Provider] <- struct{}{}
}

func TestProjectConversationDelegatesOnlyValidatedTasksAndRetainsOutcomes(t *testing.T) {
	ctx := context.Background()
	f := newCoordinatorFixture(t)
	payload, err := json.Marshal(conversationDecision{Version: 3, Tasks: []projectPlanTask{projectTask(f.designer, "ui-design")}})
	if err != nil {
		t.Fatal(err)
	}
	f.registry.plan = string(payload)
	input := f.request(f.codeChat, true)
	input.ConversationReply = true
	request, err := f.team.RequestProjectPlan(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	_ = awaitStart(t, f.registry.starts)
	result := f.collectRequest(t, request.ID)
	if result.Snapshot == nil || result.Request.AnswerCommitted {
		t.Fatal(result)
	}
	worker := awaitStart(t, f.registry.starts)
	f.registry.controls[worker.Provider] <- struct{}{}
	await(t, func() bool {
		snapshot, err := f.team.Snapshot(ctx, result.Snapshot.Run.ID)
		return err == nil && snapshot.Run.Status == teamdomain.Completed
	})
	outcomes, err := f.store.ReadProjectOutcomes(ctx, f.codeChat.ID)
	if err != nil || len(outcomes) != 1 || outcomes[0].Result != "actual result" || outcomes[0].WorkerAgentID != f.designer.ID {
		t.Fatal(outcomes, err)
	}
	other, err := f.store.ReadProjectOutcomes(ctx, f.designChat.ID)
	if err != nil || len(other) != 0 {
		t.Fatal("cross-chat outcome leak", other, err)
	}
	f.registry.plan = `{"version":3,"answer":"Follow-up.","tasks":[]}`
	request, err = f.team.RequestProjectPlan(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	inference := awaitStart(t, f.registry.starts)
	if !strings.Contains(inference.Prompt, "priorTeamOutcomes") || !strings.Contains(inference.Prompt, "actual result") {
		t.Fatal("actual delegated evidence missing from future context")
	}
	if result := f.collectRequest(t, request.ID); !result.Request.AnswerCommitted {
		t.Fatal(result)
	}
}

func TestProjectConversationRejectsMixedOrEmptyDecision(t *testing.T) {
	f := newCoordinatorFixture(t)
	roster := []chatstore.Agent{f.designer}
	for _, raw := range []string{
		`{"version":3,"answer":"","tasks":[]}`,
		`{"version":3,"answer":"reply","tasks":null}`,
		`{"version":3,"answer":"reply","tasks":[{}]}`,
		`{"version":3,"answer":"reply","answer":"duplicate","tasks":[]}`,
		`{"version":3,"answer":"reply","tasks":[],"action":"write"}`,
	} {
		if _, _, err := parseConversationDecision(raw, f.engineer.ID, roster); !errors.Is(err, ErrPlan) {
			t.Fatal("unsafe decision accepted", raw, err)
		}
	}
}

func TestProjectConversationDoesNotOverwriteChangedSource(t *testing.T) {
	ctx := context.Background()
	f := newCoordinatorFixture(t)
	f.registry.plan = `{"version":3,"answer":"Stale answer.","tasks":[]}`
	input := f.request(f.codeChat, true)
	input.ConversationReply = true
	request, err := f.team.RequestProjectPlan(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	_ = awaitStart(t, f.registry.starts)
	turn, err := f.store.StartTurn(ctx, f.codeChat.ID, "New source turn")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.store.AppendAssistant(ctx, turn.ID, "New source response"); err != nil {
		t.Fatal(err)
	}
	if err := f.store.FinishTurn(ctx, turn.ID, chatstore.StatusCompleted, ""); err != nil {
		t.Fatal(err)
	}
	result := f.collectRequest(t, request.ID)
	if result.Request.Status != teamdomain.Failed || result.Request.AnswerCommitted {
		t.Fatal(result)
	}
	messages, err := f.store.ListMessages(ctx, f.codeChat.ID)
	if err != nil || len(messages) != 2 || messages[1].Content != "New source response" {
		t.Fatal(messages, err)
	}
}
