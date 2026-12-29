package teamruntime

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"time"
	"unicode"
	"unicode/utf8"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
)

const (
	liveQATaskGoal    = "Read only qa-note.txt in the selected project; do not inspect other paths, modify files, or perform external actions."
	liveQADeliverable = "Return its single identifier verbatim, and nothing else."
	liveQAGoal        = "Create exactly one independent task for the QA reader. Use this exact goal: " + liveQATaskGoal +
		" Use this exact deliverable: " + liveQADeliverable +
		" Require only the testing skill; no dependencies. Do not read the file or answer the task yourself. Preserve the identifier in the final report."
	liveQACallTimeout = 60 * time.Second
)

// Codex streams progress commentary and final agent_message snapshots into the
// same durable assistant message. The unguessable fixture identifier proves
// the actual read, even when the transcript includes progress or Markdown.
var liveQAMarkerPattern = regexp.MustCompile(`(?i)CLAWEN-QA-[a-z0-9_-]+`)

func liveQAMarkerMatches(result, marker string) bool {
	matches := liveQAMarkerPattern.FindAllStringIndex(result, -1)
	if len(matches) != 1 {
		return false
	}
	start, end := matches[0][0], matches[0][1]
	if result[start:end] != marker {
		return false
	}
	previous, _ := utf8.DecodeLastRuneInString(result[:start])
	next, _ := utf8.DecodeRuneInString(result[end:])
	return !liveQAIdentifierRune(previous) && !liveQAIdentifierRune(next)
}

func liveQAIdentifierRune(r rune) bool {
	return unicode.IsLetter(r) || unicode.IsNumber(r) || r == '_' || r == '-'
}

func TestLiveQAMarkerMatches(t *testing.T) {
	marker := "CLAWEN-QA-0123456789abcdef"
	cases := []struct {
		name   string
		result string
		want   bool
	}{
		{"plain", marker, true},
		{"markdown", "`" + marker + "`", true},
		{"progress", "I will read the synthetic file.\n" + marker, true},
		{"wrong", "CLAWEN-QA-0000000000000000", false},
		{"trailing identifier", marker + "x", false},
		{"leading identifier", "x" + marker, false},
		{"unicode suffix", marker + "猫", false},
		{"leading hyphen", "a-" + marker, false},
		{"trailing underscore", marker + "_", false},
		{"duplicate", marker + " " + marker, false},
		{"no identifier", "Finished reading.", false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if liveQAMarkerMatches(tc.result, marker) != tc.want {
				t.Fatal("unexpected synthetic marker validation")
			}
		})
	}
}

func liveQAUnchanged(t *testing.T, projectDir, fixture, marker string) {
	t.Helper()
	got, err := os.ReadFile(fixture)
	entries, listErr := os.ReadDir(projectDir)
	if err != nil || string(got) != marker+"\n" || listErr != nil || len(entries) != 1 || entries[0].Name() != "qa-note.txt" {
		t.Fatal("disposable fixture was changed")
	}
}

// This guard allows the test to launch only three genuine provider turns, in
// order, with distinct sessions in the disposable workspace. It never alters
// the installed CLI adapter or its authentication.
type liveQARegistry struct {
	*agentcli.Registry
	workspace     string
	calls         atomic.Int32
	approved      atomic.Bool
	reportAllowed atomic.Bool
}

func (r *liveQARegistry) Prepare(req agentcli.Request) (agentcli.RunFunc, error) {
	if req.Provider != agentcli.Codex || req.WorkingDirectory != r.workspace || req.SessionID != "" {
		return nil, errors.New("live QA rejected unexpected provider, workspace or resume")
	}

	run, err := r.Registry.Prepare(req)
	if err != nil {
		return nil, err
	}

	return func(ctx context.Context, emit func(agentcli.Event)) error {
		n := r.calls.Add(1)
		switch {
		case n == 1 && strings.Contains(req.Prompt, "Propose a bounded plan only"):
		case n == 2 && r.approved.Load() && strings.Contains(req.Prompt, "Execute only this approved task"):
		case n == 3 && r.reportAllowed.Load() && strings.Contains(req.Prompt, "Synthesize the actual outcomes"):
		default:
			return errors.New("live QA rejected unexpected provider launch")
		}

		bounded, cancel := context.WithTimeout(ctx, liveQACallTimeout)
		defer cancel()
		return run(bounded, emit)
	}, nil
}

func liveQAAwait(t *testing.T, description string, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(liveQACallTimeout + 10*time.Second)
	for time.Now().Before(deadline) {
		if condition() {
			return
		}

		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("timeout: %s", description)
}

func liveQACompletedSession(t *testing.T, store *chatstore.Store, id, agentID string) chatstore.Session {
	t.Helper()
	var session chatstore.Session
	liveQAAwait(t, "completed real provider session", func() bool {
		var err error
		session, err = store.GetSession(context.Background(), id)
		if err != nil {
			t.Fatal("could not load live QA session")
		}

		switch session.Status {
		case chatstore.StatusFailed, chatstore.StatusInterrupted, chatstore.StatusCancelled:
			t.Fatalf("provider session ended with %s", session.Status)
		case chatstore.StatusCompleted:
			return true
		}
		return false
	})
	if session.AgentID != agentID || session.Provider != "codex" || session.ProviderSessionID == "" || !session.TeamManaged {
		t.Fatal("completed session lost provider identity or team ownership")
	}
	return session
}

// TestLiveCodexApprovedTeam consumes up to three actual ChatGPT/Codex turns.
// Deliberately off by default. A person must authorize the exact bounded test
// before setting the flag; it does not install a provider, log in or retry.
func TestLiveCodexApprovedTeam(t *testing.T) {
	if os.Getenv("CLAWEN_LIVE_APPROVED_TEAM") != "1" {
		t.Skip("explicit approval required for a three-turn live Codex QA")
	}
	ctx := context.Background()
	registry := agentcli.NewRegistry()
	auth, err := registry.CheckAuthentication(ctx, agentcli.Codex)
	if err != nil || auth.AuthStatus != agentcli.AuthAuthenticated {
		t.Fatal("genuine Codex CLI existing login not available; no model request made")
	}

	projectDir := t.TempDir()
	projectDir, err = filepath.EvalSymlinks(projectDir)
	if err != nil {
		t.Fatal(err)
	}

	random := make([]byte, 8)
	if _, err = rand.Read(random); err != nil {
		t.Fatal(err)
	}
	marker := "CLAWEN-QA-" + hex.EncodeToString(random)
	fixture := filepath.Join(projectDir, "qa-note.txt")
	if err = os.WriteFile(fixture, []byte(marker+"\n"), 0400); err != nil {
		t.Fatal(err)
	}
	db := filepath.Join(t.TempDir(), "live-team.sqlite3")
	store, err := chatstore.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	lead, err := store.CreateAgent(ctx, chatstore.AgentInput{Name: "QA lead", Avatar: "black", Provider: "codex", Role: "lead", SkillIDs: []string{"planning", "delegation"}, PermissionMode: "read-only"})
	if err != nil {
		t.Fatal(err)
	}
	worker, err := store.CreateAgent(ctx, chatstore.AgentInput{Name: "QA reader", Avatar: "orange", Provider: "codex", Role: "qa", SkillIDs: []string{"testing"}, PermissionMode: "read-only"})
	if err != nil {
		t.Fatal(err)
	}
	project, err := store.CreateProject(ctx, chatstore.ProjectInput{Name: "Disposable live QA", RootDir: projectDir})
	if err != nil {
		t.Fatal(err)
	}
	workspaces, err := store.ListWorkspaces(ctx, project.ID)
	if err != nil || len(workspaces) != 1 || workspaces[0].Path != projectDir {
		t.Fatal("disposable workspace unavailable")
	}
	workspace := workspaces[0]
	if _, err = store.SetProjectAgents(ctx, project.ID, []string{lead.ID, worker.ID}); err != nil {
		t.Fatal(err)
	}
	source, err := store.CreateSession(ctx, chatstore.SessionInput{AgentID: lead.ID, Provider: "codex", WorkspaceID: workspace.ID})
	if err != nil {
		t.Fatal(err)
	}

	bounded := &liveQARegistry{Registry: registry, workspace: projectDir}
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

	request, err := team.RequestProjectPlan(ctx, ProjectPlanRequestInput{LeadAgentID: lead.ID, WorkspaceID: workspace.ID, SourceSessionID: source.ID, Goal: liveQAGoal})
	if err != nil {
		t.Fatal("could not start live Codex plan")
	}
	var proposal *teamdomain.Snapshot
	liveQAAwait(t, "live proposed plan", func() bool {
		result, err := team.CollectPlan(ctx, request.ID)
		if err != nil {
			t.Fatal("could not collect live plan")
		}
		switch result.Request.Status {
		case teamdomain.Failed, teamdomain.Cancelled, teamdomain.Interrupted:
			t.Fatalf("live plan ended with %s", result.Request.Status)
		}
		proposal = result.Snapshot
		return proposal != nil
	})
	if proposal.Run.Status != teamdomain.Proposed || !proposal.Run.ProjectRouted || proposal.Run.SourceSessionID != source.ID ||
		len(proposal.Tasks) != 1 || len(proposal.Attempts) != 0 || bounded.calls.Load() != 1 {
		t.Fatal("plan is not a single unlaunched project task; no worker authorized")
	}
	task := proposal.Tasks[0]
	if task.WorkerAgentID != worker.ID || task.Status != teamdomain.Proposed || task.Goal != liveQATaskGoal ||
		task.Deliverable != liveQADeliverable || len(task.Dependencies) != 0 || len(task.RequiredSkillIDs) != 1 || task.RequiredSkillIDs[0] != "testing" {
		t.Fatal("planner did not honor exact fixture scope; no worker authorized")
	}
	planSession := liveQACompletedSession(t, store, proposal.Run.LeadSessionID, lead.ID)
	time.Sleep(350 * time.Millisecond)
	if bounded.calls.Load() != 1 {
		t.Fatal("unexpected provider launched before explicit approval")
	}
	t.Log("PASS: actual Codex lead proposed one validated task; zero workers before approval")

	bounded.approved.Store(true)
	if _, err = team.Decide(ctx, teamdomain.RunDecision{RunID: proposal.Run.ID, Revision: proposal.Run.Revision, Approve: true, Key: "live-qa-explicit-approval"}); err != nil {
		t.Fatal("explicit fixture approval failed")
	}
	var completed teamdomain.Snapshot
	liveQAAwait(t, "live worker completion", func() bool {
		var err error
		completed, err = team.Snapshot(ctx, proposal.Run.ID)
		if err != nil {
			t.Fatal("could not inspect worker state")
		}
		switch completed.Run.Status {
		case teamdomain.Failed, teamdomain.Cancelled, teamdomain.Interrupted:
			t.Fatalf("worker run ended with %s", completed.Run.Status)
		}
		return completed.Run.Status == teamdomain.Completed
	})
	if len(completed.Tasks) != 1 || len(completed.Attempts) != 1 || completed.Run.ReportSessionID != "" || bounded.calls.Load() != 2 {
		t.Fatalf("unexpected completed team shape: tasks=%d attempts=%d hasReport=%t calls=%d", len(completed.Tasks), len(completed.Attempts), completed.Run.ReportSessionID != "", bounded.calls.Load())
	}
	finishedTask := completed.Tasks[0]
	attempt := completed.Attempts[0]
	exact := strings.TrimSpace(finishedTask.Result) == marker
	markerFound := liveQAMarkerMatches(finishedTask.Result, marker)
	t.Logf("worker fixture diagnostics: taskStatus=%s readOnly=%t codex=%t exact=%t singleMarker=%t resultBytes=%d", finishedTask.Status, attempt.Permission == "read-only", attempt.Provider == "codex", exact, markerFound, len(finishedTask.Result))
	if finishedTask.Status != teamdomain.Completed || attempt.Permission != "read-only" || attempt.Provider != "codex" || !markerFound {
		t.Fatal("worker did not satisfy bounded fixture result or read-only attempt")
	}
	workerSession := liveQACompletedSession(t, store, attempt.SessionID, worker.ID)
	liveQAUnchanged(t, projectDir, fixture, marker)
	t.Log("PASS: explicit approval launched one real Codex worker; unique synthetic identifier returned, no fixture writes")

	bounded.reportAllowed.Store(true)
	reported, err := team.RequestReport(ctx, teamdomain.RunCommand{RunID: completed.Run.ID, Key: "live-qa-explicit-report"})
	if err != nil || reported.Run.ReportSessionID == "" {
		t.Fatal("explicit live report launch failed")
	}
	reportSession := liveQACompletedSession(t, store, reported.Run.ReportSessionID, lead.ID)
	if planSession.ProviderSessionID == workerSession.ProviderSessionID || planSession.ProviderSessionID == reportSession.ProviderSessionID ||
		workerSession.ProviderSessionID == reportSession.ProviderSessionID || bounded.calls.Load() != 3 {
		t.Fatal("provider sessions not distinct, or unexpected calls")
	}
	messages, err := store.ListMessages(ctx, reportSession.ID)
	if err != nil {
		t.Fatal("could not load persisted live report")
	}
	var report string
	for _, message := range messages {
		if message.Role == chatstore.RoleAssistant {
			report += message.Content
		}
	}
	if !strings.Contains(report, marker) {
		t.Fatal("live report omitted verified worker identifier")
	}

	liveQAUnchanged(t, projectDir, fixture, marker)
	t.Log("PASS: explicit report preserved verified result; three distinct real Codex sessions, no fixture writes")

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
	snapshot, err := restoredTeam.Snapshot(ctx, completed.Run.ID)
	if err != nil || snapshot.Run.Status != teamdomain.Completed || snapshot.Run.ReportSessionID != reportSession.ID ||
		len(snapshot.Tasks) != 1 || !liveQAMarkerMatches(snapshot.Tasks[0].Result, marker) || len(snapshot.Attempts) != 1 || bounded.calls.Load() != 3 {
		t.Fatal("durable completed team not restored")
	}
	t.Log("PASS: completed plan, worker result and report restored without provider relaunch")
}
