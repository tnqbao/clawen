package chatstore

import (
	"context"
	"fmt"
	"path/filepath"
	"reflect"
	"testing"

	"gauas.local/clawen/internal/teamdomain"
)

func TestLeadPageScopedBoundedStable(t *testing.T) {
	ctx := context.Background()
	f, input := routedFixture(t)
	ids := make([]string, 0, LeadPageSize+3)
	for i := 0; i < LeadPageSize+3; i++ {
		input.Goal = fmt.Sprintf("Plan %02d", i)
		snap, err := f.store.CreateTeamRun(ctx, input)
		must(t, err)
		ids = append(ids, snap.Run.ID)
		_, err = f.store.db.ExecContext(ctx, "UPDATE team_runs SET created_at=? WHERE id=?", i+1, snap.Run.ID)
		must(t, err)
	}
	other, err := f.store.CreateSession(ctx, SessionInput{AgentID: f.lead.ID, WorkspaceID: f.workspace.ID, Provider: "codex"})
	must(t, err)
	otherInput := input
	otherInput.SourceSessionID = other.ID
	unrelated, err := f.store.CreateTeamRun(ctx, otherInput)
	must(t, err)
	managed := reserveTeamTurn(t, f.store, f.workspace, f.lead)
	must(t, f.store.FinishTurn(ctx, managed.ID, StatusCompleted, ""))
	_, err = f.store.db.ExecContext(ctx, "UPDATE team_runs SET lead_session_id=? WHERE id=?", managed.SessionID, ids[0])
	must(t, err)

	pages, err := f.store.ListLeadTeamRuns(ctx, []LeadPageRequest{{SessionID: input.SourceSessionID}, {SessionID: other.ID}, {SessionID: managed.SessionID}})
	must(t, err)
	if len(pages) != 3 || len(pages[0].Runs) != LeadPageSize || !pages[0].HasMore ||
		len(pages[1].Runs) != 1 || pages[1].Runs[0].ID != unrelated.Run.ID || pages[1].HasMore ||
		!pages[2].PlanTranscript || len(pages[2].Runs) != 0 {
		t.Fatalf("bad pages: %+v", pages)
	}
	for i, run := range pages[0].Runs {
		if run.ID != ids[len(ids)-1-i] {
			t.Fatal("page order changed", i)
		}
	}
	older, err := f.store.ListLeadTeamRuns(ctx, []LeadPageRequest{{SessionID: input.SourceSessionID, Offset: LeadPageSize}})
	must(t, err)
	if len(older) != 1 || len(older[0].Runs) != 3 || older[0].HasMore || older[0].Runs[2].ID != ids[0] {
		t.Fatal("older plans inaccessible", older)
	}
	_, err = f.store.ListLeadTeamRuns(ctx, []LeadPageRequest{{SessionID: input.SourceSessionID, Offset: 1}})
	wantError(t, err, ErrInvalid)
}

func TestBatchSnapshotsMatchSingleAndOmitPrivateReview(t *testing.T) {
	ctx := context.Background()
	f := makeTeamFixture(t, filepath.Join(t.TempDir(), "query.sqlite"))
	first, request := approvalFixture(t, f, "batch-")
	_, err := f.store.CreateTeamApproval(ctx, request)
	must(t, err)
	second := approveTeam(t, f.store, f.propose(t), "second-approve")
	ids := []string{second.Run.ID, first.Run.ID}
	batch, err := f.store.TeamSnapshots(ctx, ids)
	must(t, err)
	if len(batch) != 2 {
		t.Fatal("unexpected batch size")
	}
	for i, id := range ids {
		want, err := f.store.TeamSnapshot(ctx, id)
		must(t, err)
		for _, approval := range want.Approvals {
			if approval.ReviewJSON != "" || approval.CanonicalRoot != "" {
				t.Fatal("private review exposed in normal snapshot")
			}
		}
		if !reflect.DeepEqual(batch[i], want) {
			t.Fatalf("batch snapshot differs at %s: %+v != %+v", id, batch[i], want)
		}
	}
	private, err := f.store.TeamSnapshotForEdit(ctx, first.Run.ID)
	must(t, err)
	if len(private.Approvals) != 1 || private.Approvals[0].ReviewJSON != request.ReviewJSON || private.Approvals[0].CanonicalRoot != request.CanonicalRoot {
		t.Fatal("edit projection did not preserve exact private review")
	}

	events, err := f.store.TeamEventsBatch(ctx, ids, 0)
	must(t, err)
	for _, id := range ids {
		want, err := f.store.TeamEvents(ctx, id, 0)
		must(t, err)
		actual := []teamdomain.Event{}
		for _, event := range events {
			if event.RunID == id {
				actual = append(actual, event)
			}
		}
		if !reflect.DeepEqual(actual, want) {
			t.Fatal("batch events mismatch", id)
		}
	}
	_, err = f.store.TeamSnapshots(ctx, []string{first.Run.ID, first.Run.ID})
	wantError(t, err, ErrInvalid)
}

func TestPendingTeamRunsSkipsOccupiedAndDependent(t *testing.T) {
	ctx := context.Background()
	f := makeTeamFixture(t, filepath.Join(t.TempDir(), "ready.sqlite"))
	draft := f.propose(t)
	run := approveTeam(t, f.store, f.propose(t), "ready-approve")
	ids := []string{draft.Run.ID, run.Run.ID}
	pending, err := f.store.PendingTeamRuns(ctx, ids, nil)
	must(t, err)
	if len(pending) != 1 || pending[0].ID != run.Run.ID || !pending[0].Ready {
		t.Fatal(pending)
	}
	pending, err = f.store.PendingTeamRuns(ctx, ids, []string{f.first.ID})
	must(t, err)
	if len(pending) != 1 || pending[0].Ready {
		t.Fatal("occupied/dependent queue misclassified", pending)
	}
	attempt := startAttempt(t, f.store, run.Tasks[0].ID, "codex", "ready-start")
	pending, err = f.store.PendingTeamRuns(ctx, ids, nil)
	must(t, err)
	if len(pending) != 1 || pending[0].Ready {
		t.Fatal("incomplete dependency misclassified", pending)
	}
	completeTeamProvider(t, f, attempt, f.first, "ready-complete")
	_, err = f.store.FinishTeamAttempt(ctx, teamdomain.FinishAttempt{AttemptID: attempt.ID, Status: teamdomain.Completed, Result: "done", Key: "finish"})
	must(t, err)
	pending, err = f.store.PendingTeamRuns(ctx, ids, nil)
	must(t, err)
	if len(pending) != 1 || !pending[0].Ready {
		t.Fatal("completed dependency not dispatched", pending)
	}
}
