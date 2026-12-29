package chatstore

import (
	"context"
	"testing"

	"gauas.local/clawen/internal/teamdomain"
)

func TestTeamSourceProjection(t *testing.T) {
	ctx := context.Background()
	f, input := routedFixture(t)
	s := f.store
	sourceID := input.SourceSessionID
	direct, err := s.CreateSession(ctx, SessionInput{AgentID: f.lead.ID, Provider: f.lead.Provider, WorkspaceID: f.workspace.ID})
	must(t, err)
	planner := reserveTeamTurn(t, s, f.workspace, f.lead)
	must(t, s.FinishTurn(ctx, planner.ID, StatusCompleted, ""))
	worker := reserveTeamTurn(t, s, f.workspace, f.first)
	must(t, s.FinishTurn(ctx, worker.ID, StatusCompleted, ""))
	completedForkTurn(t, s, sourceID, "Review", "Ready")

	assertSession := func(id string, teamSource, managed bool) {
		t.Helper()
		item, err := s.GetSession(ctx, id)
		must(t, err)
		if item.TeamSource != teamSource || item.TeamManaged != managed {
			t.Fatalf("session %s: source=%v managed=%v; want source=%v managed=%v", id, item.TeamSource, item.TeamManaged, teamSource, managed)
		}
	}

	assertSession(sourceID, false, false)
	f.propose(t) // Older/manual run without a linked chat must not classify one.
	assertSession(direct.ID, false, false)
	assertSession(sourceID, false, false)

	input.LeadSessionID = planner.SessionID
	first, err := s.CreateTeamRun(ctx, input)
	must(t, err)
	input.LeadSessionID = ""
	second, err := s.CreateTeamRun(ctx, input)
	must(t, err)
	assertSession(sourceID, true, false)
	assertSession(direct.ID, false, false)
	assertSession(planner.SessionID, false, true)
	assertSession(worker.SessionID, false, true)

	for _, run := range []teamdomain.Snapshot{first, second} {
		_, err = s.DecideTeamRun(ctx, teamdomain.RunDecision{RunID: run.Run.ID, Revision: run.Run.Revision, Approve: false, Key: "reject-" + run.Run.ID})
		must(t, err)
	}
	fork, err := s.ForkSession(ctx, ForkInput{SessionID: sourceID})
	must(t, err)
	if fork.TeamSource || fork.TeamManaged || fork.ForkSourceSessionID != sourceID {
		t.Fatal(fork)
	}
	assertSession(fork.ID, false, false)
	assertSession(sourceID, true, false) // Historical rejected runs remain linked.

	for _, agentID := range []string{"", f.lead.ID} {
		items, err := s.ListSessions(ctx, agentID)
		must(t, err)
		seen := map[string]bool{}
		for _, item := range items {
			if seen[item.ID] || item.TeamSource != (item.ID == sourceID) {
				t.Fatalf("duplicate or incorrectly classified session: %+v", item)
			}
			seen[item.ID] = true
		}
		if !seen[sourceID] || !seen[direct.ID] || !seen[fork.ID] || !seen[planner.SessionID] {
			t.Fatal("missing source, direct, fork or managed transcript")
		}
	}
}
