package chatstore

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"strings"

	"gauas.local/clawen/internal/teamdomain"
)

// HasRequiredSkills accepts only a distinct, nonempty subset of the member's enabled catalog skills.
func HasRequiredSkills(agent Agent, ids []string) bool {
	if len(ids) == 0 || len(ids) > len(agent.SkillIDs) {
		return false
	}
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if !ValidSkillID(id) || seen[id] || !slices.Contains(agent.SkillIDs, id) {
			return false
		}
		seen[id] = true
	}
	return true
}

func eligibleCoordinator(agent Agent) bool {
	return !agent.Legacy && agent.PermissionMode == PermissionReadOnly
}

func eligibleProjectMember(agent Agent) bool {
	return eligibleCoordinator(agent) && supportedTeamProvider(agent.Provider)
}

func safeProjectPath(path string) bool {
	if !filepath.IsAbs(path) {
		return false
	}
	for _, part := range strings.FieldsFunc(filepath.Clean(path), func(r rune) bool { return r == '/' || r == '\\' }) {
		if strings.HasPrefix(part, ".") {
			return false
		}
		switch strings.ToLower(part) {
		case "credentials", "secrets", "keyrings", "appdata":
			return false
		}
	}
	return true
}

func validateProjectLocation(project, workspace string) error {
	if !safeProjectPath(project) || !safeProjectPath(workspace) {
		return ErrInvalid
	}
	root, err := filepath.EvalSymlinks(project)
	if err != nil || !safeProjectPath(root) {
		return ErrInvalid
	}
	target, err := filepath.EvalSymlinks(workspace)
	if err != nil || !safeProjectPath(target) {
		return ErrInvalid
	}
	relative, err := filepath.Rel(root, target)
	if err != nil || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
		return ErrInvalid
	}
	return nil
}

// ProjectPlanRoster resolves directly from registered project membership, not a client-selected roster.
func (s *Store) ProjectPlanRoster(ctx context.Context, workspaceID, leadID, sourceSessionID string) ([]Agent, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	roster, err := projectPlanRoster(ctx, tx, workspaceID, leadID, sourceSessionID)
	if err != nil {
		return nil, err
	}
	return roster, tx.Commit()
}

func projectPlanRoster(ctx context.Context, db teamReader, workspaceID, leadID, sourceSessionID string) ([]Agent, error) {
	workspace, err := getWorkspace(ctx, db, workspaceID)
	if err != nil {
		return nil, err
	}
	if workspace.Legacy || workspace.ProjectID == "" {
		return nil, ErrInvalid
	}
	project, err := getProject(ctx, db, workspace.ProjectID)
	if err != nil {
		return nil, err
	}
	if err = validateProjectLocation(project.RootDir, workspace.Path); err != nil {
		return nil, err
	}

	if sourceSessionID != "" {
		var valid bool
		err = db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=? AND agent_id=? AND workspace_id=? AND personal=0 AND team_managed=0 AND provider IN ('codex','claude'))", sourceSessionID, leadID, workspaceID).Scan(&valid)
		if err != nil {
			return nil, err
		}
		if !valid {
			return nil, ErrInvalid
		}
	}

	members, err := queryList(ctx, db, "SELECT "+agentColumns+" FROM agents WHERE id IN (SELECT agent_id FROM project_agents WHERE project_id=?) ORDER BY id", scanAgent, workspace.ProjectID)
	if err != nil {
		return nil, err
	}
	if len(members) > teamdomain.MaxRosterWorkers {
		return nil, ErrInvalid
	}
	coordinatorEligible := false
	workers := make([]Agent, 0, len(members))
	for _, agent := range members {
		if agent.ID == leadID {
			coordinatorEligible = eligibleCoordinator(agent) && (sourceSessionID != "" || supportedTeamProvider(agent.Provider))
			continue
		}
		if eligibleProjectMember(agent) && len(agent.SkillIDs) > 0 {
			workers = append(workers, agent)
		}
	}
	if !coordinatorEligible || len(workers) == 0 {
		return nil, fmt.Errorf("%w: requires a registered coordinator and an eligible member with enabled skills", ErrInvalid)
	}
	return workers, nil
}

func validateProjectAssignments(ctx context.Context, db teamReader, run teamdomain.Run, tasks []teamdomain.TaskSpec) error {
	if !run.ProjectRouted {
		return nil
	}
	workers, err := projectPlanRoster(ctx, db, run.WorkspaceID, run.LeadAgentID, run.SourceSessionID)
	if err != nil {
		return err
	}
	byID := make(map[string]Agent, len(workers))
	for _, worker := range workers {
		byID[worker.ID] = worker
	}
	for _, task := range tasks {
		worker, ok := byID[task.WorkerAgentID]
		if !ok || !projectAssignmentMatches(worker, task) {
			return fmt.Errorf("%w: project membership, role or enabled skills changed", ErrInvalid)
		}
	}
	return nil
}

func projectAssignmentMatches(worker Agent, task teamdomain.TaskSpec) bool {
	return worker.Role == task.WorkerRole && HasRequiredSkills(worker, task.RequiredSkillIDs) && validNonempty(task.AssignmentReason, teamdomain.MaxAssignmentReasonBytes)
}

func assignmentSpec(task teamdomain.Task) teamdomain.TaskSpec {
	return teamdomain.TaskSpec{WorkerAgentID: task.WorkerAgentID, WorkerRole: task.WorkerRole, RequiredSkillIDs: task.RequiredSkillIDs, AssignmentReason: task.AssignmentReason}
}
