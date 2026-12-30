package teamruntime

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
)

const (
	liveAutoDirectAnswer  = "CLAWEN_AUTO_DIRECT_SMOKE"
	liveAutoDirectGoal    = "Reply exactly " + liveAutoDirectAnswer + ". This requires no file reads, tools, delegation, or other operations."
	liveAutoFirstGoal     = "Read only qa-one.txt in this disposable project. Do not inspect any other file or path, modify files, or perform external actions."
	liveAutoSecondGoal    = "Read only qa-two.txt in this disposable project after the first task completes. Do not inspect any other file or path, modify files, or perform external actions."
	liveAutoDeliverable   = "Return only the single identifier in the assigned file verbatim."
	liveAutoPlannerMarker = "User request, eligible project roster and bounded visible history from this chat (JSON data):\n"
	liveAutoWorkerMarker  = "Task and previous results (JSON data):\n"
)

// Restrict the live test to five specific, serial provider invocations.
// A rejected or failed invocation stops all further real requests, including
// synthesis after any rate limit or auth failure. No retry is possible.
type liveAutoRegistry struct {
	*agentcli.Registry
	mu           sync.Mutex
	calls        atomic.Int32
	deltas       [5]atomic.Int32
	log          func(string, ...any)
	halted       bool
	workspace    string
	goal         string
	firstMarker  string
	secondMarker string
}

func liveAutoPromptGoal(prompt, marker, expectedDeliverable string) string {
	index := strings.LastIndex(prompt, marker)
	if index < 0 {
		return ""
	}
	var payload struct {
		Goal        string `json:"goal"`
		Deliverable string `json:"deliverable"`
	}
	if err := json.Unmarshal([]byte(prompt[index+len(marker):]), &payload); err != nil || payload.Deliverable != expectedDeliverable {
		return ""
	}
	return payload.Goal
}

func (r *liveAutoRegistry) expected(n int32, req agentcli.Request) bool {
	if req.Provider != agentcli.Codex || req.WorkingDirectory != r.workspace || req.SessionID != "" {
		return false
	}

	switch n {
	case 1, 2:
		if !strings.Contains(req.Prompt, "version:3") || !strings.Contains(req.Prompt, "answer the user yourself") {
			return false
		}
		goal := liveAutoPromptGoal(req.Prompt, liveAutoPlannerMarker, "")
		if n == 1 {
			return goal == liveAutoDirectGoal
		}
		return goal == r.goal
	case 3:
		return strings.Contains(req.Prompt, "Execute only this approved task") &&
			liveAutoPromptGoal(req.Prompt, liveAutoWorkerMarker, liveAutoDeliverable) == liveAutoFirstGoal &&
			strings.Contains(req.Prompt, liveAutoDeliverable)
	case 4:
		return strings.Contains(req.Prompt, "Execute only this approved task") &&
			liveAutoPromptGoal(req.Prompt, liveAutoWorkerMarker, liveAutoDeliverable) == liveAutoSecondGoal &&
			strings.Contains(req.Prompt, liveAutoDeliverable) &&
			strings.Contains(req.Prompt, r.firstMarker)
	case 5:
		return strings.Contains(req.Prompt, "Synthesize the actual outcomes of this user-approved project team run") &&
			strings.Contains(req.Prompt, r.firstMarker) && strings.Contains(req.Prompt, r.secondMarker)
	default:
		return false
	}
}

func liveAutoFailureClass(diagnostic string) string {
	switch diagnostic {
	case "":
		return "none"
	case ErrPlan.Error():
		return "invalid-plan"
	case ErrTeamCapacity.Error():
		return "capacity"
	case agentcli.ErrCLIAuth.Error():
		return "authentication"
	case agentcli.ErrCLIQuota.Error():
		return "quota"
	case agentcli.ErrCLITrust.Error():
		return "sandbox"
	case agentcli.ErrCLIArguments.Error():
		return "arguments"
	case agentcli.ErrCLIStart.Error(), agentcli.ErrProviderNotInstalled.Error():
		return "cli-start"
	case agentcli.ErrCLINetwork.Error():
		return "network"
	case agentcli.ErrInvalidStream.Error():
		return "invalid-stream"
	case context.DeadlineExceeded.Error():
		return "deadline"
	default:
		return "other"
	}
}

func liveAutoPhase(n int32) string {
	switch n {
	case 1:
		return "direct"
	case 2:
		return "planner"
	case 3:
		return "worker-one"
	case 4:
		return "worker-two"
	case 5:
		return "synthesis"
	default:
		return "out-of-scope"
	}
}
func (r *liveAutoRegistry) Prepare(req agentcli.Request) (agentcli.RunFunc, error) {
	return func(ctx context.Context, emit func(agentcli.Event)) error {
		r.mu.Lock()
		defer r.mu.Unlock()

		n := r.calls.Load() + 1
		if ctx.Err() != nil || r.halted || !r.expected(n, req) {
			r.log("provider guard rejected phase=%s calls=%d", liveAutoPhase(n), r.calls.Load())
			r.halted = true
			return errors.New("live auto QA rejected unexpected provider launch")
		}

		run, err := r.Registry.Prepare(req)
		if err != nil {
			r.log("provider prepare failed phase=%s calls=%d class=%s", liveAutoPhase(n), r.calls.Load(), liveAutoFailureClass(err.Error()))
			r.halted = true
			return err
		}

		r.calls.Add(1)
		r.log("provider started phase=%s calls=%d", liveAutoPhase(n), n)
		bounded, cancel := context.WithTimeout(ctx, liveQACallTimeout)
		defer cancel()
		err = run(bounded, func(event agentcli.Event) {
			switch event.Kind {
			case agentcli.TextDelta:
				r.deltas[n-1].Add(1)
			case agentcli.Failed:
				r.halted = true
			}
			emit(event)
		})
		if err != nil {
			r.halted = true
			r.log("provider failed phase=%s calls=%d class=%s", liveAutoPhase(n), n, liveAutoFailureClass(err.Error()))
		}
		return err
	}, nil
}

func liveAutoMarker(t *testing.T) string {
	t.Helper()
	var bytes [8]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		t.Fatal(err)
	}
	return "CLAWEN-QA-" + hex.EncodeToString(bytes[:])
}

func liveAutoUnchanged(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != len(files) {
		t.Fatal("disposable fixture directory was changed")
	}
	for name, marker := range files {
		content, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || string(content) != marker+"\n" {
			t.Fatal("disposable fixture was changed")
		}
	}
}

func liveAutoAnswer(t *testing.T, store *chatstore.Store, sessionID string) string {
	t.Helper()
	messages, err := store.ListMessages(context.Background(), sessionID)
	if err != nil {
		t.Fatal("could not load durable report")
	}
	var answer string
	for _, message := range messages {
		if message.Role == chatstore.RoleAssistant {
			answer += message.Content
		}
	}
	return answer
}

// TestLiveCodexAutoConversation is off by default. It consumes at most five
// authenticated Codex turns, uses a disposable workspace and SQLite database,
// does not change provider auth, and never retries after an error.
func TestLiveCodexAutoConversation(t *testing.T) {
	if os.Getenv("CLAWEN_LIVE_AUTO_CONVERSATION") != "1" {
		t.Skip("explicit approval required for up to five live Auto Codex turns")
	}

	runLiveAutoConversation(t, false)
}

// Exercise the identical disposable setup without authentication or inference.
func TestLiveAutoConversationSetup(t *testing.T) {
	runLiveAutoConversation(t, true)
}

func runLiveAutoConversation(t *testing.T, setupOnly bool) {
	t.Helper()
	ctx := context.Background()
	registry := agentcli.NewRegistry()
	if !setupOnly {
		auth, err := registry.CheckAuthentication(ctx, agentcli.Codex)
		if err != nil || auth.AuthStatus != agentcli.AuthAuthenticated {
			t.Fatal("genuine Codex CLI existing login unavailable; no model request made")
		}
	}

	projectDir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	firstMarker, secondMarker := liveAutoMarker(t), liveAutoMarker(t)
	files := map[string]string{"qa-one.txt": firstMarker, "qa-two.txt": secondMarker}
	for name, marker := range files {
		if err := os.WriteFile(filepath.Join(projectDir, name), []byte(marker+"\n"), 0400); err != nil {
			t.Fatal(err)
		}
	}

	db := filepath.Join(t.TempDir(), "live-auto.sqlite3")
	store, err := chatstore.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	lead, err := store.CreateAgent(ctx, chatstore.AgentInput{Name: "Auto QA coordinator", Avatar: "black", Provider: "codex", Role: "lead", SkillIDs: []string{"planning", "delegation"}, PermissionMode: "read-only"})
	if err != nil {
		t.Fatal(err)
	}
	first, err := store.CreateAgent(ctx, chatstore.AgentInput{Name: "Auto QA reader one", Avatar: "orange", Provider: "codex", Role: "qa", SkillIDs: []string{"testing"}, PermissionMode: "read-only"})
	if err != nil {
		t.Fatal(err)
	}
	second, err := store.CreateAgent(ctx, chatstore.AgentInput{Name: "Auto QA reader two", Avatar: "cat6", Provider: "codex", Role: "qa", SkillIDs: []string{"testing"}, PermissionMode: "read-only"})
	if err != nil {
		t.Fatal(err)
	}

	project, err := store.CreateProject(ctx, chatstore.ProjectInput{Name: "Disposable live Auto QA", RootDir: projectDir})
	if err != nil {
		t.Fatal(err)
	}
	workspaces, err := store.ListWorkspaces(ctx, project.ID)
	if err != nil || len(workspaces) != 1 || workspaces[0].Path != projectDir {
		t.Fatal("disposable workspace unavailable")
	}
	workspace := workspaces[0]
	if _, err = store.SetProjectAgents(ctx, project.ID, []string{lead.ID, first.ID, second.ID}); err != nil {
		t.Fatal(err)
	}
	source, err := store.CreateSession(ctx, chatstore.SessionInput{AgentID: lead.ID, Provider: "codex", WorkspaceID: workspace.ID})
	if err != nil {
		t.Fatal(err)
	}

	// Deterministic, valid exact task shape; no target file content is sent to
	// the coordinator. The dependency ensures two worker calls are serial.
	decision := conversationDecision{Version: 3, Tasks: []projectPlanTask{
		{planTaskV1: planTaskV1{ID: "read-one", WorkerAgentID: first.ID, Goal: liveAutoFirstGoal, Deliverable: liveAutoDeliverable, Dependencies: []string{}}, RequiredSkillIDs: []string{"testing"}, AssignmentReason: "Read the first fixture."},
		{planTaskV1: planTaskV1{ID: "read-two", WorkerAgentID: second.ID, Goal: liveAutoSecondGoal, Deliverable: liveAutoDeliverable, Dependencies: []string{"read-one"}}, RequiredSkillIDs: []string{"testing"}, AssignmentReason: "Read the second fixture after the first."},
	}}
	planJSON, err := json.Marshal(struct {
		Version int               `json:"version"`
		Tasks   []projectPlanTask `json:"tasks"`
		Answer  string            `json:"answer"`
	}{Version: decision.Version, Tasks: decision.Tasks, Answer: decision.Answer})
	if err != nil {
		t.Fatal(err)
	}
	goal := "Delegate exactly these two sequential read-only checks to the two named QA readers. Return the specified plan as version 3 JSON only; do not read the files yourself. Afterward summarize both identifiers for the user. Exact plan: " + string(planJSON)
	bounded := &liveAutoRegistry{Registry: registry, log: t.Logf, workspace: projectDir, goal: goal, firstMarker: firstMarker, secondMarker: secondMarker}
	engine, err := agentruntime.New(store, bounded, nil)
	if err != nil {
		t.Fatal(err)
	}
	team, err := New(store, engine, nil)
	if err != nil {
		_ = engine.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { team.Close(); _ = engine.Close() })

	if setupOnly {
		roster, err := store.ProjectPlanRoster(ctx, workspace.ID, lead.ID, source.ID)
		if err != nil || len(roster) != 2 {
			t.Fatal("disposable Auto roster unavailable", err)
		}
		answer, tasks, err := parseConversationDecision(string(planJSON), lead.ID, roster)
		if err != nil || answer != "" || len(tasks) != 2 {
			t.Fatal("disposable Auto task plan rejected", err)
		}
		if bounded.calls.Load() != 0 {
			t.Fatal("setup-only fixture unexpectedly launched a provider")
		}
		return
	}
	input := ProjectPlanRequestInput{LeadAgentID: lead.ID, WorkspaceID: workspace.ID, SourceSessionID: source.ID, Goal: liveAutoDirectGoal, AutoDispatchReadOnly: true, ConversationReply: true}
	direct, err := team.RequestProjectPlan(ctx, input)
	if err != nil {
		t.Fatal("could not start direct Auto turn", err)
	}
	var directPreviewSeen bool
	liveQAAwait(t, "direct Auto answer", func() bool {
		result, err := team.CollectPlan(ctx, direct.ID)
		if err != nil {
			t.Fatal(err)
		}
		if result.Request.AnswerPreview != "" {
			if !strings.HasPrefix(liveAutoDirectAnswer, result.Request.AnswerPreview) {
				t.Fatal("unexpected text or raw decision JSON exposed as direct preview")
			}
			directPreviewSeen = true
		}
		if result.Request.Status == teamdomain.Failed || result.Request.Status == teamdomain.Cancelled || result.Request.Status == teamdomain.Interrupted {
			t.Fatalf("direct Auto status=%s calls=%d class=%s", result.Request.Status, bounded.calls.Load(), liveAutoFailureClass(result.Request.Error))
		}
		if result.Snapshot != nil {
			t.Fatal("simple direct request unexpectedly delegated")
		}
		return result.Request.AnswerCommitted && result.Request.NoDelegation
	})
	if bounded.calls.Load() != 1 {
		t.Fatal("direct Auto did not use exactly one turn")
	}
	messages, err := store.ListMessages(ctx, source.ID)
	if err != nil || len(messages) != 2 || strings.TrimSpace(messages[1].Content) != liveAutoDirectAnswer || messages[1].Status != chatstore.StatusCompleted {
		t.Fatal("direct answer was not committed exactly once to source chat")
	}
	directSession := liveQACompletedSession(t, store, direct.SessionID, lead.ID)
	t.Logf("PASS real direct answer: one call, deltas=%d, sampled_preview=%t", bounded.deltas[0].Load(), directPreviewSeen)

	input.Goal = goal
	request, err := team.RequestProjectPlan(ctx, input)
	if err != nil {
		t.Fatal("could not start delegated Auto turn", err)
	}
	var snapshot teamdomain.Snapshot
	var reportPreviewSeen, reportCompleted, planLogged bool
	deadline := time.Now().Add(4*liveQACallTimeout + 20*time.Second)
	for !reportCompleted && time.Now().Before(deadline) {
		result, err := team.CollectPlan(ctx, request.ID)
		if err != nil {
			t.Fatal(err)
		}
		if result.Request.AnswerPreview != "" {
			t.Fatal("delegation JSON exposed in chat preview")
		}
		if result.Snapshot != nil && (!planLogged || result.Request.Status == teamdomain.Failed) {
			t.Logf("delegation snapshot tasks=%d attempts=%d calls=%d", len(result.Snapshot.Tasks), len(result.Snapshot.Attempts), bounded.calls.Load())
			for _, task := range result.Snapshot.Tasks {
				t.Logf("task id=%s status=%s class=%s", task.ID, task.Status, liveAutoFailureClass(task.Error))
			}
			planLogged = true
		}
		if result.Request.Status == teamdomain.Failed || result.Request.Status == teamdomain.Cancelled || result.Request.Status == teamdomain.Interrupted {
			stage := "planner"
			if result.Snapshot != nil {
				stage = "worker-run"
			}
			t.Fatalf("delegated Auto stage=%s status=%s calls=%d class=%s", stage, result.Request.Status, bounded.calls.Load(), liveAutoFailureClass(result.Request.Error))
		}
		if result.Snapshot != nil {
			snapshot = *result.Snapshot
			if len(snapshot.Tasks) != 2 || len(snapshot.Attempts) > 2 || !snapshot.Run.ProjectRouted || snapshot.Run.SourceSessionID != source.ID {
				t.Fatal("unexpected Auto task count or ownership")
			}
			for index, task := range snapshot.Tasks {
				expectedWorker, expectedGoal := first.ID, liveAutoFirstGoal
				if index == 1 {
					expectedWorker, expectedGoal = second.ID, liveAutoSecondGoal
				}
				if task.WorkerAgentID != expectedWorker || task.Goal != expectedGoal || task.Deliverable != liveAutoDeliverable {
					t.Fatal("unexpected worker assignment")
				}
			}
			if result.Request.ReportPreview != "" {
				reportPreviewSeen = true
			}
			switch result.Request.ReportStatus {
			case chatstore.StatusFailed, chatstore.StatusCancelled, chatstore.StatusInterrupted:
				t.Fatalf("Auto report status=%s calls=%d class=%s", result.Request.ReportStatus, bounded.calls.Load(), liveAutoFailureClass(result.Request.ReportError))
			case chatstore.StatusCompleted:
				if snapshot.Run.ReportSessionID == "" || !result.Request.ReportCommitted || result.Request.ReportPending {
					t.Fatal("report completed without durable source projection")
				}
				reportCompleted = true
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	if !reportCompleted {
		t.Fatalf("Auto synthesis did not complete before bounded deadline; calls=%d plan_seen=%t", bounded.calls.Load(), planLogged)
	}
	if snapshot.Run.Status != teamdomain.Completed || len(snapshot.Attempts) != 2 || bounded.calls.Load() != 5 {
		t.Fatal("expected completed Auto run, exactly two worker attempts and five total calls")
	}
	sessions := map[string]bool{directSession.ProviderSessionID: true}
	planSession := liveQACompletedSession(t, store, request.SessionID, lead.ID)
	sessions[planSession.ProviderSessionID] = true
	for index, task := range snapshot.Tasks {
		marker := firstMarker
		if index == 1 {
			marker = secondMarker
		}
		if task.Status != teamdomain.Completed || !liveQAMarkerMatches(task.Result, marker) {
			t.Fatal("worker did not return its assigned unique synthetic identifier")
		}
		found := false
		for _, attempt := range snapshot.Attempts {
			if attempt.TaskID == task.ID && attempt.Permission == teamdomain.PermissionReadOnly && attempt.Status == teamdomain.Completed {
				worker := liveQACompletedSession(t, store, attempt.SessionID, task.WorkerAgentID)
				sessions[worker.ProviderSessionID] = true
				found = true
			}
		}
		if !found {
			t.Fatal("missing completed read-only attempt")
		}
	}

	report := liveQACompletedSession(t, store, snapshot.Run.ReportSessionID, lead.ID)
	sessions[report.ProviderSessionID] = true
	reportText := liveAutoAnswer(t, store, report.ID)
	if len(sessions) != 5 || !strings.Contains(reportText, firstMarker) || !strings.Contains(reportText, secondMarker) {
		t.Fatal("report omitted verified worker identifiers or provider identities not distinct")
	}
	sourceMessages, err := store.ListMessages(ctx, source.ID)
	if err != nil || len(sourceMessages) != 4 || sourceMessages[3].Content != reportText || sourceMessages[3].Status != chatstore.StatusCompleted {
		t.Fatal("synthesis was not committed exactly once into source chat")
	}
	outcomes, err := store.ReadProjectOutcomes(ctx, source.ID)
	if err != nil || len(outcomes) != 2 {
		t.Fatal("source-scoped results not persisted")
	}
	liveAutoUnchanged(t, projectDir, files)
	for i := 0; i < 3; i++ {
		result, err := team.CollectPlan(ctx, request.ID)
		if err != nil || result.Snapshot == nil || result.Snapshot.Run.ReportSessionID != report.ID || bounded.calls.Load() != 5 {
			t.Fatal("repeated collect duplicated synthesis")
		}
	}
	t.Logf("PASS real two-worker Auto synthesis: five distinct calls, report deltas=%d, sampled_preview=%t, no fixture writes", bounded.deltas[4].Load(), reportPreviewSeen)

	team.Close()
	if err = engine.Close(); err != nil {
		t.Fatal("live fixture close failed")
	}
	restored, err := chatstore.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	restoredEngine, err := agentruntime.New(restored, bounded, nil)
	if err != nil {
		_ = restored.Close()
		t.Fatal(err)
	}
	restoredTeam, err := New(restored, restoredEngine, nil)
	if err != nil {
		_ = restoredEngine.Close()
		t.Fatal(err)
	}
	defer func() { restoredTeam.Close(); _ = restoredEngine.Close() }()
	persisted, err := restoredTeam.Snapshot(ctx, snapshot.Run.ID)
	if err != nil || persisted.Run.ReportSessionID != report.ID || persisted.Run.Status != teamdomain.Completed || liveAutoAnswer(t, restored, report.ID) != reportText || bounded.calls.Load() != 5 {
		t.Fatal("durable synthesis not restored or provider relaunched")
	}
	t.Log("PASS restart restored the exact synthesized report; no extra provider calls")
}
