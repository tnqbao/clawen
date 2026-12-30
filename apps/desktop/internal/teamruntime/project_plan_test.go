package teamruntime

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
)

func TestProjectPlanAutomaticMixedProviders(t *testing.T) {
	ctx := context.Background()
	f := setup(t)
	ids := append([]string{f.input.LeadAgentID}, f.input.WorkerAgentIDs...)
	roles := []string{"lead", "code", "design"}
	for i, id := range ids {
		agent, err := f.store.GetAgent(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		agent.Role, agent.SkillIDs = roles[i], nil
		if _, err = f.store.UpdateAgent(ctx, id, agent.AgentInput); err != nil {
			t.Fatal(err)
		}
	}
	workspace, err := f.store.GetWorkspace(ctx, f.input.WorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.store.SetProjectAgents(ctx, workspace.ProjectID, ids); err != nil {
		t.Fatal(err)
	}
	outsider, err := f.store.CreateAgent(ctx, chatstore.AgentInput{Name: "Outside", Avatar: "cat4", Provider: "claude", Role: "design"})
	if err != nil {
		t.Fatal(err)
	}
	source, err := f.store.CreateSession(ctx, chatstore.SessionInput{AgentID: ids[0], Provider: "codex", WorkspaceID: workspace.ID})
	if err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(projectPlanDocument{Version: 2, Tasks: []projectPlanTask{
		{planTaskV1: planTaskV1{ID: "code", WorkerAgentID: ids[1], Goal: "Inspect code", Deliverable: "Review"}, RequiredSkillIDs: []string{"coding"}, AssignmentReason: "Engineering expertise"},
		{planTaskV1: planTaskV1{ID: "design", WorkerAgentID: ids[2], Goal: "Inspect interface", Deliverable: "Design review"}, RequiredSkillIDs: []string{"ui-design"}, AssignmentReason: "Interface expertise"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	f.registry.plan = string(body)
	request, err := f.team.RequestProjectPlan(ctx, ProjectPlanRequestInput{LeadAgentID: ids[0], WorkspaceID: workspace.ID, Goal: "Review project", SourceSessionID: source.ID})
	if err != nil {
		t.Fatal(err)
	}
	planner := awaitStart(t, f.registry.starts)
	for _, value := range []string{ids[1], ids[2], "coding", "ui-design", "code", "design", "claude"} {
		if !strings.Contains(planner.Prompt, value) {
			t.Fatalf("missing roster data %q", value)
		}
	}
	if !strings.Contains(planner.Prompt, "one coherent assignment per teammate") || !strings.Contains(planner.Prompt, "dependencies only when") {
		t.Fatal("planner efficiency guidance missing")
	}
	if strings.Contains(planner.Prompt, outsider.ID) {
		t.Fatal("out-of-project agent leaked")
	}
	if !request.ProjectRouted || request.SourceSessionID != source.ID || len(request.WorkerAgentIDs) != 2 {
		t.Fatal(request)
	}
	var result ProposalResult
	await(t, func() bool {
		result, err = f.team.CollectPlan(ctx, request.ID)
		if err != nil || result.Request.Status == teamdomain.Failed {
			t.Fatal(result, err)
		}
		return result.Snapshot != nil
	})
	snap := result.Snapshot
	if !snap.Run.ProjectRouted || snap.Run.SourceSessionID != source.ID || snap.Tasks[0].WorkerRole != "code" || snap.Tasks[1].WorkerRole != "design" || snap.Tasks[1].AssignmentReason != "Interface expertise" {
		t.Fatal(*snap)
	}
	select {
	case <-f.registry.starts:
		t.Fatal("worker started before approval")
	default:
	}
	_, err = f.team.Decide(ctx, teamdomain.RunDecision{RunID: snap.Run.ID, Revision: snap.Run.Revision, Approve: true, Key: "project-approve"})
	if err != nil {
		t.Fatal(err)
	}
	first, second := awaitStart(t, f.registry.starts), awaitStart(t, f.registry.starts)
	if first.Provider == second.Provider {
		t.Fatal("mixed providers lost")
	}
	if !strings.Contains(first.Prompt, "requiredSkillIds") || !strings.Contains(second.Prompt, "assignmentReason") {
		t.Fatal("assignment metadata missing")
	}
	f.registry.controls["codex"] <- struct{}{}
	f.registry.controls["claude"] <- struct{}{}
}

func TestProjectPlanSchemaRejectsInvalidAssignments(t *testing.T) {
	roster := []chatstore.Agent{
		{ID: "engineer", AgentInput: chatstore.AgentInput{Role: "code", SkillIDs: []string{"coding"}}},
		{ID: "designer", AgentInput: chatstore.AgentInput{Role: "design", SkillIDs: []string{"ui-design"}}},
	}
	format := func(worker, skills string) string {
		return fmt.Sprintf(`{"version":2,"tasks":[{"id":"a","workerAgentId":%q,"goal":"inspect","deliverable":"findings","dependencies":[],"requiredSkillIds":%s,"assignmentReason":"fit"}]}`, worker, skills)
	}
	for _, c := range []struct{ worker, skills string }{
		{"outsider", `["coding"]`}, {"lead", `["coding"]`}, {"engineer", `["ui-design"]`}, {"engineer", `["debugging"]`}, {"engineer", `["coding","coding"]`}, {"engineer", `[]`}, {"engineer", `["invented"]`},
	} {
		if _, err := ParseProjectPlan(format(c.worker, c.skills), "lead", roster); err == nil {
			t.Fatalf("accepted %v", c)
		}
	}
	valid := format("engineer", `["coding"]`)
	if _, err := ParseProjectPlan(valid, "lead", roster); err != nil {
		t.Fatal(err)
	}
	if _, err := ParsePlan(strings.Replace(valid, `"version":2`, `"version":1`, 1), "lead", []string{"engineer"}); err == nil {
		t.Fatal("v1 accepted v2-only fields")
	}
}
