package teamruntime

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
)

const coordinatorTestModel = "qa-model"

// Expose a synthetic capability without reading the host's provider cache.
func (*fixtureRegistry) ModelCapabilities(provider agentcli.ProviderID) agentcli.ModelCapabilities {
	return agentcli.ModelCapabilities{
		Provider: provider, Models: []agentcli.ModelChoice{{ID: coordinatorTestModel, Efforts: []string{"high"}}},
	}
}

type coordinatorFixture struct {
	fixture
	planner, engineer, designer chatstore.Agent
	codeChat, designChat        chatstore.Session
}

func newCoordinatorFixture(t *testing.T) coordinatorFixture {
	t.Helper()
	ctx := context.Background()
	f := setup(t)
	agents := make([]chatstore.Agent, 0, 3)
	ids := append([]string{f.input.LeadAgentID}, f.input.WorkerAgentIDs...)
	roles := []string{"lead", "code", "design"}
	for i, id := range ids {
		agent, err := f.store.GetAgent(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		agent.Role, agent.SkillIDs = roles[i], nil
		agent, err = f.store.UpdateAgent(ctx, id, agent.AgentInput)
		if err != nil {
			t.Fatal(err)
		}
		agents = append(agents, agent)
	}

	workspace, err := f.store.GetWorkspace(ctx, f.input.WorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.store.SetProjectAgents(ctx, workspace.ProjectID, ids); err != nil {
		t.Fatal(err)
	}
	chat := func(agent chatstore.Agent) chatstore.Session {
		t.Helper()
		session, err := f.store.CreateSession(ctx, chatstore.SessionInput{AgentID: agent.ID, Provider: agent.Provider, WorkspaceID: workspace.ID})
		if err != nil {
			t.Fatal(err)
		}
		return session
	}
	return coordinatorFixture{fixture: f, planner: agents[0], engineer: agents[1], designer: agents[2], codeChat: chat(agents[1]), designChat: chat(agents[2])}
}

func (f coordinatorFixture) request(chat chatstore.Session, auto bool) ProjectPlanRequestInput {
	return ProjectPlanRequestInput{LeadAgentID: chat.AgentID, WorkspaceID: chat.WorkspaceID, SourceSessionID: chat.ID, Goal: "Inspect only relevant project files", AutoDispatchReadOnly: auto}
}

func projectTask(worker chatstore.Agent, skill string) projectPlanTask {
	return projectPlanTask{
		planTaskV1:       planTaskV1{ID: worker.ID, WorkerAgentID: worker.ID, Goal: "Inspect", Deliverable: "Findings"},
		RequiredSkillIDs: []string{skill}, AssignmentReason: "Enabled capability",
	}
}

func (f coordinatorFixture) setPlan(t *testing.T, tasks ...projectPlanTask) {
	t.Helper()
	if tasks == nil {
		tasks = []projectPlanTask{}
	}
	body, err := json.Marshal(projectPlanDocument{Version: 2, Tasks: tasks})
	if err != nil {
		t.Fatal(err)
	}
	f.registry.plan = string(body)
}

func (f coordinatorFixture) collectRequest(t *testing.T, id string) ProposalResult {
	t.Helper()
	var result ProposalResult
	await(t, func() bool {
		var err error
		result, err = f.team.CollectPlan(context.Background(), id)
		if err != nil {
			t.Fatal(err)
		}
		return result.Request.Status != teamdomain.Running
	})
	return result
}

func TestDynamicCoordinatorScopedAutoDispatchAndManualReview(t *testing.T) {
	ctx := context.Background()
	f := newCoordinatorFixture(t)
	// A code-only agent can coordinate without a planning/delegation role;
	// the old planning role is just another possible worker.
	f.setPlan(t, projectTask(f.planner, "planning"), projectTask(f.designer, "ui-design"))
	missing := f.request(f.codeChat, true)
	missing.SourceSessionID = ""
	if _, err := f.team.RequestProjectPlan(ctx, missing); !errors.Is(err, ErrInput) {
		t.Fatalf("missing chat accepted: %v", err)
	}
	mismatch := f.request(f.codeChat, true)
	mismatch.LeadAgentID = f.designer.ID
	if _, err := f.team.RequestProjectPlan(ctx, mismatch); !errors.Is(err, chatstore.ErrInvalid) {
		t.Fatalf("mismatched chat accepted: %v", err)
	}

	request, err := f.team.RequestProjectPlan(ctx, f.request(f.codeChat, true))
	if err != nil {
		t.Fatal(err)
	}
	planner := awaitStart(t, f.registry.starts)
	if planner.Provider != "codex" || !request.AutoDispatchReadOnly || request.SourceSessionID != f.codeChat.ID || slices.Contains(request.WorkerAgentIDs, f.engineer.ID) || !slices.Contains(request.WorkerAgentIDs, f.planner.ID) {
		t.Fatal(request, planner.Provider)
	}
	// Team-managed transcripts cannot become nested coordinators.
	nested := f.request(f.codeChat, true)
	nested.SourceSessionID = request.SessionID
	if _, err := f.team.RequestProjectPlan(ctx, nested); !errors.Is(err, chatstore.ErrInvalid) {
		t.Fatalf("nested delegation accepted: %v", err)
	}
	if _, err := f.team.RequestProjectPlan(ctx, f.request(f.codeChat, true)); !errors.Is(err, ErrTeamState) {
		t.Fatalf("duplicate pending plan accepted: %v", err)
	}

	proposal := f.collectRequest(t, request.ID)
	if proposal.Snapshot == nil || proposal.Snapshot.Run.Status != teamdomain.Queued || proposal.Snapshot.Run.LeadAgentID != f.engineer.ID || proposal.Snapshot.Run.SourceSessionID != f.codeChat.ID {
		t.Fatal(proposal)
	}
	runID := proposal.Snapshot.Run.ID
	first, second := awaitStart(t, f.registry.starts), awaitStart(t, f.registry.starts)
	if first.Provider == second.Provider || !strings.Contains(first.Prompt, "read-only") || !strings.Contains(second.Prompt, "Do not delegate") {
		t.Fatal(first.Provider, second.Provider)
	}
	if again, err := f.team.CollectPlan(ctx, request.ID); err != nil || again.Snapshot == nil || again.Snapshot.Run.ID != runID {
		t.Fatalf("collect created duplicate run: %+v, %v", again, err)
	}
	f.registry.controls["codex"] <- struct{}{}
	f.registry.controls["claude"] <- struct{}{}
	await(t, func() bool {
		snapshot, err := f.team.Snapshot(ctx, runID)
		if err != nil {
			t.Fatal(err)
		}
		return snapshot.Run.Status == teamdomain.Completed
	})
	snapshot, err := f.team.Snapshot(ctx, runID)
	if err != nil || len(snapshot.Attempts) != 2 {
		t.Fatal(snapshot, err)
	}
	for _, attempt := range snapshot.Attempts {
		if attempt.Permission != teamdomain.PermissionReadOnly || attempt.Status != teamdomain.Completed {
			t.Fatal(attempt)
		}
	}
	events, err := f.team.Events(ctx, runID, 0)
	if err != nil {
		t.Fatal(err)
	}
	var automatic, manual int
	for _, event := range events {
		switch event.Kind {
		case "team-auto-approved":
			automatic++
		case "team-approved":
			manual++
		}
	}
	if automatic != 1 || manual != 0 {
		t.Fatalf("incorrect approval provenance: auto=%d manual=%d", automatic, manual)
	}

	// A second chat can coordinate the first agent without changing either role.
	f.setPlan(t, projectTask(f.engineer, "coding"))
	if _, err := f.runtime.SetSessionModelOptions(f.designChat.ID, coordinatorTestModel, "high"); err != nil {
		t.Fatal(err)
	}
	request, err = f.team.RequestProjectPlan(ctx, f.request(f.designChat, false))
	if err != nil {
		t.Fatal(err)
	}
	planner = awaitStart(t, f.registry.starts)
	if planner.Provider != "claude" || planner.Model != coordinatorTestModel || planner.Effort != "high" || request.AutoDispatchReadOnly {
		t.Fatal(request)
	}
	secondPlan := f.collectRequest(t, request.ID)
	if secondPlan.Snapshot == nil || secondPlan.Snapshot.Run.Status != teamdomain.Proposed || secondPlan.Snapshot.Run.LeadAgentID != f.designer.ID {
		t.Fatal(secondPlan)
	}
	select {
	case <-f.registry.starts:
		t.Fatal("manual plan started before explicit approval")
	default:
	}

	pages, err := f.team.LeadRuns(ctx, []chatstore.LeadPageRequest{{SessionID: f.codeChat.ID}, {SessionID: f.designChat.ID}})
	if err != nil || len(pages) != 2 || len(pages[0].Runs) != 1 || len(pages[1].Runs) != 1 || pages[0].Runs[0].ID != runID || pages[1].Runs[0].ID != secondPlan.Snapshot.Run.ID {
		t.Fatalf("run leaked outside originating chat: %+v %v", pages, err)
	}
	approved, err := f.team.Decide(ctx, teamdomain.RunDecision{RunID: secondPlan.Snapshot.Run.ID, Revision: secondPlan.Snapshot.Run.Revision, Approve: true, Key: "designer-approved"})
	if err != nil {
		t.Fatal(err)
	}
	_ = awaitStart(t, f.registry.starts)
	f.registry.controls["codex"] <- struct{}{}
	await(t, func() bool {
		snapshot, err := f.team.Snapshot(ctx, approved.Run.ID)
		if err != nil {
			t.Fatal(err)
		}
		return snapshot.Run.Status == teamdomain.Completed
	})
	report, err := f.team.RequestReport(ctx, teamdomain.RunCommand{RunID: approved.Run.ID, Key: "designer-report"})
	if err != nil || report.Run.ReportSessionID == "" {
		t.Fatal(report, err)
	}
	reportLaunch := awaitStart(t, f.registry.starts)
	if reportLaunch.Model != coordinatorTestModel || reportLaunch.Effort != "high" || reportLaunch.Provider != "claude" {
		t.Fatal(reportLaunch)
	}

	for _, agent := range []chatstore.Agent{f.engineer, f.designer, f.planner} {
		current, err := f.store.GetAgent(ctx, agent.ID)
		if err != nil || current.Role != agent.Role {
			t.Fatal(current, err)
		}
	}
}

func TestAutoCoordinatorCanDeclineDelegationAndCancelBeforeCollect(t *testing.T) {
	ctx := context.Background()
	f := newCoordinatorFixture(t)
	f.setPlan(t)
	request, err := f.team.RequestProjectPlan(ctx, f.request(f.codeChat, true))
	if err != nil {
		t.Fatal(err)
	}
	_ = awaitStart(t, f.registry.starts)
	result := f.collectRequest(t, request.ID)
	if result.Snapshot != nil || !result.Request.NoDelegation || result.Request.Status != teamdomain.Completed {
		t.Fatal(result)
	}

	f.setPlan(t, projectTask(f.planner, "planning"))
	request, err = f.team.RequestProjectPlan(ctx, f.request(f.codeChat, true))
	if err != nil {
		t.Fatal(err)
	}
	_ = awaitStart(t, f.registry.starts)
	await(t, func() bool {
		message, err := f.runtime.TeamTurn(ctx, request.SessionID, request.TurnID)
		if err != nil {
			t.Fatal(err)
		}
		return message.Status == chatstore.StatusCompleted
	})
	cancelled, err := f.team.CancelPlan(ctx, request.ID)
	if err != nil || cancelled.Status != teamdomain.Cancelled {
		t.Fatal(cancelled, err)
	}
	result = f.collectRequest(t, request.ID)
	if result.Snapshot != nil || result.Request.Status != teamdomain.Cancelled {
		t.Fatal(result)
	}
	runs, err := f.team.ListRuns(ctx, f.codeChat.WorkspaceID)
	if err != nil || len(runs) != 0 {
		t.Fatal(runs, err)
	}
	select {
	case <-f.registry.starts:
		t.Fatal("worker launched despite decline/cancel")
	default:
	}
}

func TestAutoCoordinatorRejectsMalformedEmptyPlans(t *testing.T) {
	for _, raw := range []string{`{"version":2}`, `{"version":2,"tasks":null}`, `{"version":2,"tasks":[],"autoDispatchReadOnly":true}`} {
		if _, err := parseProjectPlan(raw, "agent", nil, true); !errors.Is(err, ErrPlan) {
			t.Fatalf("accepted invalid plan %s: %v", raw, err)
		}
	}
	if _, err := ParseProjectPlan(`{"version":2,"tasks":[]}`, "agent", nil); !errors.Is(err, ErrPlan) {
		t.Fatalf("empty manual plan accepted: %v", err)
	}
}

func TestOrdinaryChatDoesNotLaunchTeamPlan(t *testing.T) {
	ctx := context.Background()
	f := newCoordinatorFixture(t)
	if _, err := f.runtime.Send(f.codeChat.ID, "Explain this function"); err != nil {
		t.Fatal(err)
	}
	start := awaitStart(t, f.registry.starts)
	if strings.Contains(start.Prompt, "Propose a bounded plan") {
		t.Fatal("ordinary message used team planner")
	}
	f.registry.controls["codex"] <- struct{}{}
	await(t, func() bool {
		chat, err := f.store.GetSession(ctx, f.codeChat.ID)
		if err != nil {
			t.Fatal(err)
		}
		return chat.Status == chatstore.StatusCompleted
	})
	runs, err := f.team.ListRuns(ctx, f.codeChat.WorkspaceID)
	if err != nil || len(runs) != 0 {
		t.Fatal(runs, err)
	}
	select {
	case <-f.registry.starts:
		t.Fatal("ordinary chat dispatched another provider")
	default:
	}
}
