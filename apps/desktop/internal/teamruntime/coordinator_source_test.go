package teamruntime

import (
	"context"
	"errors"
	"strings"
	"testing"

	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
)

func seedVisibleTurn(t *testing.T, f coordinatorFixture, chat chatstore.Session, user, assistant string) {
	t.Helper()
	ctx := context.Background()
	turn, err := f.store.StartTurnWithModelOptions(ctx, chat.ID, user, chat.Model, chat.Effort)
	if err != nil {
		t.Fatal(err)
	}
	if err = f.store.AppendAssistant(ctx, turn.ID, assistant); err != nil {
		t.Fatal(err)
	}
	if err = f.store.FinishTurn(ctx, turn.ID, chatstore.StatusCompleted, ""); err != nil {
		t.Fatal(err)
	}
}

func TestCoordinatorInheritsAlternateAndChangedProfileSource(t *testing.T) {
	for _, scenario := range []struct {
		name, selectedProvider, changedProfile string
	}{
		{"alternate", "claude", "codex"},
		{"changed-profile", "codex", "claude"},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			ctx := context.Background()
			f := newCoordinatorFixture(t)
			input := chatstore.SessionInput{AgentID: f.engineer.ID, WorkspaceID: f.codeChat.WorkspaceID, Provider: scenario.selectedProvider, Model: coordinatorTestModel, Effort: "high"}
			source, err := f.store.CreateSession(ctx, input)
			if err != nil {
				t.Fatal(err)
			}
			seedVisibleTurn(t, f, source, "Only this source context", "Previous source answer")
			seedVisibleTurn(t, f, f.designChat, "Other chat private marker", "Other answer")
			f.engineer.Provider = scenario.changedProfile
			if _, err := f.store.UpdateAgent(ctx, f.engineer.ID, f.engineer.AgentInput); err != nil {
				t.Fatal(err)
			}
			f.setPlan(t, projectTask(f.planner, "planning"))
			plan, err := f.team.RequestProjectPlan(ctx, f.request(source, false))
			if err != nil {
				t.Fatal(err)
			}
			launch := awaitStart(t, f.registry.starts)
			if string(launch.Provider) != scenario.selectedProvider || launch.Model != coordinatorTestModel || launch.Effort != "high" || launch.SessionID != "" {
				t.Fatal(launch)
			}
			if !strings.Contains(launch.Prompt, "Only this source context") || !strings.Contains(launch.Prompt, "Previous source answer") || strings.Contains(launch.Prompt, "Other chat private marker") {
				t.Fatal("source transcript incorrectly scoped")
			}

			// Even a blank default profile cannot invalidate a valid existing chat.
			f.engineer.Provider = ""
			if _, err := f.store.UpdateAgent(ctx, f.engineer.ID, f.engineer.AgentInput); err != nil {
				t.Fatal(err)
			}
			proposal := f.collectRequest(t, plan.ID)
			if proposal.Snapshot == nil || proposal.Snapshot.Run.LeadAgentID != f.engineer.ID {
				t.Fatal(proposal)
			}
			approved, err := f.team.Decide(ctx, teamdomain.RunDecision{RunID: proposal.Snapshot.Run.ID, Revision: 1, Approve: true, Key: "review-approve"})
			if err != nil {
				t.Fatal(err)
			}
			worker := awaitStart(t, f.registry.starts)
			if worker.Provider != "codex" || strings.Contains(worker.Prompt, "Other chat private marker") {
				t.Fatal(worker)
			}
			f.registry.controls["codex"] <- struct{}{}
			await(t, func() bool {
				snapshot, err := f.team.Snapshot(ctx, approved.Run.ID)
				if err != nil {
					t.Fatal(err)
				}
				return snapshot.Run.Status == teamdomain.Completed
			})
			report, err := f.team.RequestReport(ctx, teamdomain.RunCommand{RunID: approved.Run.ID, Key: "report"})
			if err != nil || report.Run.ReportSessionID == "" {
				t.Fatal(report, err)
			}
			reportLaunch := awaitStart(t, f.registry.starts)
			if string(reportLaunch.Provider) != scenario.selectedProvider || reportLaunch.Model != coordinatorTestModel || reportLaunch.Effort != "high" || reportLaunch.SessionID != "" {
				t.Fatal(reportLaunch)
			}
			// Ordinary worker sessions never inherit arbitrarily selected providers.
			if _, err := f.store.CreateTeamSession(ctx, chatstore.SessionInput{AgentID: f.planner.ID, WorkspaceID: source.WorkspaceID, Provider: "claude"}); !errors.Is(err, chatstore.ErrInvalid) {
				t.Fatalf("worker provider mismatch accepted: %v", err)
			}
		})
	}
}

func TestStopAutoPlanAfterCollectionCancelsLinkedRun(t *testing.T) {
	ctx := context.Background()
	f := newCoordinatorFixture(t)
	f.setPlan(t, projectTask(f.planner, "planning"))
	request, err := f.team.RequestProjectPlan(ctx, f.request(f.codeChat, true))
	if err != nil {
		t.Fatal(err)
	}
	_ = awaitStart(t, f.registry.starts)
	proposal := f.collectRequest(t, request.ID)
	_ = awaitStart(t, f.registry.starts)

	cancelled, err := f.team.CancelPlan(ctx, request.ID)
	if err != nil || cancelled.RunID != proposal.Snapshot.Run.ID || cancelled.Status != teamdomain.Cancelled {
		t.Fatal(cancelled, err)
	}
	snapshot, err := f.team.Snapshot(ctx, cancelled.RunID)
	if err != nil || snapshot.Run.Status != teamdomain.Cancelled || len(snapshot.Attempts) != 1 || snapshot.Attempts[0].Status != teamdomain.Cancelled {
		t.Fatal(snapshot, err)
	}
	again, err := f.team.CollectPlan(ctx, request.ID)
	if err != nil || again.Request.Status != teamdomain.Cancelled || again.Request.RunID != cancelled.RunID {
		t.Fatal(again, err)
	}
}
