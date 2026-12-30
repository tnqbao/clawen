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

func TestConversationAnswerPreviewStrictPrefix(t *testing.T) {
	const prefix = "{\"version\":3,\"tasks\":[],\"answer\":\""
	for _, test := range []struct{ raw, want string }{
		{prefix + "hello", "hello"},
		{prefix + "hello\\", "hello"},
		{prefix + "hello\\u20", "hello"},
		{prefix + "hello\\u20ac", "hello€"},
		{prefix + "hello\\ud83d", "hello"},
		{prefix + "hello\\ud83d\\ude03", "hello😃"},
		{prefix + "hello\\nworld", "hello\nworld"},
		{prefix + "hello\\q", ""},
		{prefix + "hello\nworld", ""},
		{prefix + "hello\",\"tasks\":[{}", ""},
		{prefix + "hello\"}", "hello"},
		{"{\"version\":3,\"tasks\":[{\"id\":\"private\"}],\"answer\":\"hidden", ""},
		{"{\"version\":3,\"answer\":\"secret", ""},
		{"{\"version\":2,\"tasks\":[],\"answer\":\"no", ""},
		{prefix + strings.Repeat("x", chatstore.MaxCoordinatorReplyBytes+1), ""},
	} {
		if got := conversationAnswerPreview(test.raw); got != test.want {
			t.Fatalf("preview %q: got %q want %q", truncate(test.raw, 100), truncate(got, 100), truncate(test.want, 100))
		}
	}
}

func TestProjectConversationStreamsActualDirectAnswer(t *testing.T) {
	ctx := context.Background()
	f := newCoordinatorFixture(t)
	f.registry.planChunks = []string{`{"version":3,"tasks":[],"answer":"Hello`, ` world"}`}
	f.registry.planGate = make(chan struct{}, 1)
	input := f.request(f.codeChat, true)
	input.ConversationReply = true
	plan, err := f.team.RequestProjectPlan(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	_ = awaitStart(t, f.registry.starts)
	await(t, func() bool {
		result, err := f.team.CollectPlan(ctx, plan.ID)
		if err != nil {
			t.Fatal(err)
		}
		return result.Request.Status == teamdomain.Running && result.Request.AnswerPreview == "Hello"
	})
	messages, err := f.store.ListMessages(ctx, f.codeChat.ID)
	if err != nil || len(messages) != 0 {
		t.Fatalf("partial answer persisted as committed: %v %v", messages, err)
	}
	f.registry.planGate <- struct{}{}
	collected := f.collectRequest(t, plan.ID)
	if !collected.Request.AnswerCommitted || collected.Request.AnswerPreview != "" {
		t.Fatal(collected)
	}
	messages, err = f.store.ListMessages(ctx, f.codeChat.ID)
	if err != nil || len(messages) != 2 || messages[1].Content != "Hello world" {
		t.Fatal(messages, err)
	}
	select {
	case launch := <-f.registry.starts:
		t.Fatal("redundant provider call", launch)
	default:
	}
}

func beginMultiWorkerConversation(t *testing.T, f coordinatorFixture) (PlanRequest, string) {
	t.Helper()
	raw, err := json.Marshal(conversationDecision{Version: 3, Tasks: []projectPlanTask{projectTask(f.planner, "planning"), projectTask(f.designer, "ui-design")}})
	if err != nil {
		t.Fatal(err)
	}
	f.registry.plan = string(raw)
	input := f.request(f.codeChat, true)
	input.ConversationReply = true
	plan, err := f.team.RequestProjectPlan(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	_ = awaitStart(t, f.registry.starts)
	result := f.collectRequest(t, plan.ID)
	if result.Snapshot == nil || !result.Request.ReportPending {
		t.Fatal(result)
	}
	return plan, result.Snapshot.Run.ID
}

func TestProjectConversationAutoReportCommitsExactlyOnce(t *testing.T) {
	ctx := context.Background()
	f := newCoordinatorFixture(t)
	f.registry.reportGate = make(chan struct{}, 1)
	plan, runID := beginMultiWorkerConversation(t, f)
	first, second := awaitStart(t, f.registry.starts), awaitStart(t, f.registry.starts)
	f.registry.controls[first.Provider] <- struct{}{}
	f.registry.controls[second.Provider] <- struct{}{}

	report := awaitStart(t, f.registry.starts)
	followup := f.request(f.codeChat, true)
	followup.ConversationReply = true
	if _, err := f.team.RequestProjectPlan(ctx, followup); !errors.Is(err, ErrTeamState) {
		t.Fatal("overlapping source turn accepted during report", err)
	}
	if !strings.Contains(report.Prompt, "Synthesize the actual outcomes") || strings.Count(report.Prompt, "actual result") != 2 {
		t.Fatal("missing actual worker outcomes", report.Prompt)
	}
	await(t, func() bool {
		result, err := f.team.CollectPlan(ctx, plan.ID)
		if err != nil {
			t.Fatal(err)
		}
		return result.Request.ReportStatus == chatstore.StatusRunning && result.Request.ReportPreview == "actual "
	})
	messages, err := f.store.ListMessages(ctx, f.codeChat.ID)
	if err != nil || len(messages) != 0 {
		t.Fatal("partial report persisted", messages, err)
	}
	f.registry.reportGate <- struct{}{}
	await(t, func() bool {
		result, err := f.team.CollectPlan(ctx, plan.ID)
		if err != nil {
			t.Fatal(err)
		}
		return !result.Request.ReportPending && result.Request.ReportCommitted
	})
	result, err := f.team.CollectPlan(ctx, plan.ID)
	if err != nil || result.Snapshot == nil || result.Snapshot.Run.ID != runID || result.Snapshot.Run.ReportSessionID == "" ||
		result.Request.ReportStatus != chatstore.StatusCompleted || result.Request.ReportPreview != "" {
		t.Fatal(result, err)
	}
	messages, err = f.store.ListMessages(ctx, f.codeChat.ID)
	if err != nil || len(messages) != 2 || messages[1].Content != "actual report" || messages[1].TurnID != "coordinator-"+result.Snapshot.Run.ReportTurnID {
		t.Fatal(messages, err)
	}
	outcomes, err := f.store.ReadProjectOutcomes(ctx, f.codeChat.ID)
	if err != nil || len(outcomes) != 2 {
		t.Fatal(outcomes, err)
	}
	for _, outcome := range outcomes {
		if outcome.Result != "actual result" {
			t.Fatal(outcome)
		}
	}
	select {
	case launch := <-f.registry.starts:
		t.Fatal("duplicate report call", launch)
	default:
	}
}

func TestProjectConversationStopAutoReport(t *testing.T) {
	ctx := context.Background()
	f := newCoordinatorFixture(t)
	f.registry.reportGate = make(chan struct{}, 1)
	plan, _ := beginMultiWorkerConversation(t, f)
	first, second := awaitStart(t, f.registry.starts), awaitStart(t, f.registry.starts)
	f.registry.controls[first.Provider] <- struct{}{}
	f.registry.controls[second.Provider] <- struct{}{}
	_ = awaitStart(t, f.registry.starts)

	if _, err := f.team.CancelPlan(ctx, plan.ID); err != nil {
		t.Fatal(err)
	}
	await(t, func() bool {
		result, err := f.team.CollectPlan(ctx, plan.ID)
		return err == nil && !result.Request.ReportPending && result.Request.ReportStatus == chatstore.StatusCancelled && !result.Request.ReportCommitted
	})
	messages, err := f.store.ListMessages(ctx, f.codeChat.ID)
	if err != nil || len(messages) != 0 {
		t.Fatal(messages, err)
	}
	outcomes, err := f.store.ReadProjectOutcomes(ctx, f.codeChat.ID)
	if err != nil || len(outcomes) != 2 {
		t.Fatal(outcomes, err)
	}
}

func TestProjectConversationReportPreservesChangedSource(t *testing.T) {
	ctx := context.Background()
	f := newCoordinatorFixture(t)
	f.registry.reportGate = make(chan struct{}, 1)
	plan, _ := beginMultiWorkerConversation(t, f)
	first, second := awaitStart(t, f.registry.starts), awaitStart(t, f.registry.starts)
	f.registry.controls[first.Provider] <- struct{}{}
	f.registry.controls[second.Provider] <- struct{}{}
	_ = awaitStart(t, f.registry.starts)
	seedVisibleTurn(t, f, f.codeChat, "New source user", "New source assistant")
	f.registry.reportGate <- struct{}{}

	await(t, func() bool {
		result, err := f.team.CollectPlan(ctx, plan.ID)
		return err == nil && !result.Request.ReportPending && result.Request.ReportStatus == chatstore.StatusCompleted &&
			!result.Request.ReportCommitted && result.Request.ReportError != ""
	})
	result, err := f.team.CollectPlan(ctx, plan.ID)
	if err != nil || result.Snapshot.Run.ReportSessionID == "" {
		t.Fatal(result, err)
	}
	transcript, err := f.store.ListMessages(ctx, result.Snapshot.Run.ReportSessionID)
	if err != nil || len(transcript) != 2 || transcript[1].Content != "actual report" {
		t.Fatal(transcript, err)
	}
	messages, err := f.store.ListMessages(ctx, f.codeChat.ID)
	if err != nil || len(messages) != 2 || messages[1].Content != "New source assistant" {
		t.Fatal(messages, err)
	}
}

func TestProjectConversationCancelWorkersDoesNotSynthesize(t *testing.T) {
	ctx := context.Background()
	f := newCoordinatorFixture(t)
	plan, runID := beginMultiWorkerConversation(t, f)
	_, _ = awaitStart(t, f.registry.starts), awaitStart(t, f.registry.starts)
	cancelled, err := f.team.CancelPlan(ctx, plan.ID)
	if err != nil || cancelled.ReportPending || cancelled.Status != teamdomain.Cancelled {
		t.Fatal(cancelled, err)
	}
	snapshot, err := f.team.Snapshot(ctx, runID)
	if err != nil || snapshot.Run.ReportSessionID != "" || snapshot.Run.Status != teamdomain.Cancelled {
		t.Fatal(snapshot, err)
	}
	select {
	case launch := <-f.registry.starts:
		t.Fatal("report unexpectedly started", launch)
	default:
	}
}

func TestProjectConversationAllWorkersFailedNoSynthesis(t *testing.T) {
	ctx := context.Background()
	f := newCoordinatorFixture(t)
	f.registry.failWorkers = true
	plan, _ := beginMultiWorkerConversation(t, f)
	first, second := awaitStart(t, f.registry.starts), awaitStart(t, f.registry.starts)
	f.registry.controls[first.Provider] <- struct{}{}
	f.registry.controls[second.Provider] <- struct{}{}
	await(t, func() bool {
		result, err := f.team.CollectPlan(ctx, plan.ID)
		return err == nil && !result.Request.ReportPending && result.Request.Status == teamdomain.Failed &&
			result.Snapshot.Run.ReportSessionID == ""
	})
	select {
	case launch := <-f.registry.starts:
		t.Fatal("all-failed run attempted synthesis", launch)
	default:
	}
}
