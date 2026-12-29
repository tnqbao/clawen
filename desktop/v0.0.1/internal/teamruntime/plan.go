package teamruntime

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"strings"
	"unicode/utf8"

	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
)

const (
	schemaVersion = 1
	maxPlanBytes  = 64 * 1024
)

var (
	ErrPlan = errors.New("Invalid team plan: return only the requested versioned JSON with valid agents, tasks and dependencies.")
	localID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
)

type planDocument struct {
	Version int          `json:"version"`
	Tasks   []planTaskV1 `json:"tasks"`
}

type planTaskV1 struct {
	ID            string   `json:"id"`
	WorkerAgentID string   `json:"workerAgentId"`
	Goal          string   `json:"goal"`
	Deliverable   string   `json:"deliverable"`
	Dependencies  []string `json:"dependencies"`
}

type projectPlanTask struct {
	planTaskV1
	RequiredSkillIDs []string `json:"requiredSkillIds"`
	AssignmentReason string   `json:"assignmentReason"`
}

type projectPlanDocument struct {
	Version int               `json:"version"`
	Tasks   []projectPlanTask `json:"tasks"`
}

func taskSpec(task planTaskV1) teamdomain.TaskSpec {
	return teamdomain.TaskSpec{ID: task.ID, WorkerAgentID: task.WorkerAgentID, Goal: task.Goal, Deliverable: task.Deliverable, Dependencies: task.Dependencies}
}

// ParsePlan accepts one exact JSON document, never ordinary assistant prose,
// Markdown fences or a fragment of a larger answer. It has no action fields.
func ParsePlan(raw string, lead string, allowed []string) ([]teamdomain.TaskSpec, error) {
	if len(raw) > maxPlanBytes || !utf8.ValidString(raw) || !uniqueJSONKeys([]byte(raw)) {
		return nil, ErrPlan
	}

	var plan planDocument
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&plan); err != nil || plan.Version != schemaVersion || len(plan.Tasks) == 0 || len(plan.Tasks) > teamdomain.MaxTasks {
		return nil, ErrPlan
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return nil, ErrPlan
	}

	tasks := make([]teamdomain.TaskSpec, 0, len(plan.Tasks))
	for _, task := range plan.Tasks {
		tasks = append(tasks, taskSpec(task))
	}
	return validatePlanTasks(tasks, lead, allowed)
}

func ParseProjectPlan(raw, lead string, roster []chatstore.Agent) ([]teamdomain.TaskSpec, error) {
	return parseProjectPlan(raw, lead, roster, false)
}

func parseProjectPlan(raw, lead string, roster []chatstore.Agent, allowEmpty bool) ([]teamdomain.TaskSpec, error) {
	if len(raw) > maxPlanBytes || !utf8.ValidString(raw) || !uniqueJSONKeys([]byte(raw)) {
		return nil, ErrPlan
	}
	var plan projectPlanDocument
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&plan); err != nil || plan.Version != 2 || plan.Tasks == nil || (!allowEmpty && len(plan.Tasks) == 0) || len(plan.Tasks) > teamdomain.MaxTasks {
		return nil, ErrPlan
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return nil, ErrPlan
	}
	members := make(map[string]chatstore.Agent, len(roster))
	allowed := make([]string, 0, len(roster))
	for _, agent := range roster {
		if agent.ID == lead {
			continue
		}
		members[agent.ID] = agent
		allowed = append(allowed, agent.ID)
	}
	tasks := make([]teamdomain.TaskSpec, 0, len(plan.Tasks))
	for _, task := range plan.Tasks {
		worker, exists := members[task.WorkerAgentID]
		reason := strings.TrimSpace(task.AssignmentReason)
		if !exists || !validText(reason, teamdomain.MaxAssignmentReasonBytes) || !chatstore.HasRequiredSkills(worker, task.RequiredSkillIDs) {
			return nil, ErrPlan
		}
		spec := taskSpec(task.planTaskV1)
		spec.RequiredSkillIDs, spec.AssignmentReason, spec.WorkerRole = task.RequiredSkillIDs, reason, worker.Role
		tasks = append(tasks, spec)
	}
	return validatePlanTasks(tasks, lead, allowed)
}

func validatePlanTasks(tasks []teamdomain.TaskSpec, lead string, allowed []string) ([]teamdomain.TaskSpec, error) {
	workers := make(map[string]bool, len(allowed))
	for _, id := range allowed {
		workers[id] = true
	}

	ids := make(map[string]teamdomain.TaskSpec, len(tasks))
	for i := range tasks {
		task := &tasks[i]
		task.Goal = strings.TrimSpace(task.Goal)
		task.Deliverable = strings.TrimSpace(task.Deliverable)
		if !localID.MatchString(task.ID) || task.WorkerAgentID == lead || !workers[task.WorkerAgentID] || !validText(task.Goal, teamdomain.MaxGoalBytes) || !validText(task.Deliverable, teamdomain.MaxDeliverableBytes) {
			return nil, ErrPlan
		}
		if _, duplicate := ids[task.ID]; duplicate {
			return nil, ErrPlan
		}
		ids[task.ID] = *task
	}

	visited, visiting := make(map[string]bool), make(map[string]bool)
	var acyclic func(id string) bool
	acyclic = func(id string) bool {
		if visited[id] {
			return true
		}
		if visiting[id] {
			return false
		}
		task, exists := ids[id]
		if !exists || len(task.Dependencies) > teamdomain.MaxTasks {
			return false
		}
		visiting[id] = true
		seen := make(map[string]bool)
		for _, dep := range task.Dependencies {
			if seen[dep] || !acyclic(dep) {
				return false
			}
			seen[dep] = true
		}
		visiting[id] = false
		visited[id] = true
		return true
	}
	for id := range ids {
		if !acyclic(id) {
			return nil, ErrPlan
		}
	}
	return tasks, nil
}

func validText(s string, max int) bool {
	return strings.TrimSpace(s) != "" && len(s) <= max && utf8.ValidString(s)
}

// encoding/json accepts duplicate object fields. Reject them before decoding
// the schema so an apparently visible plan cannot hide another assignment.
func uniqueJSONKeys(raw []byte) bool {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	var value func(int) bool
	value = func(depth int) bool {
		if depth > 8 {
			return false
		}
		token, err := decoder.Token()
		if err != nil {
			return false
		}
		delim, compound := token.(json.Delim)
		if !compound {
			return true
		}
		if delim != '{' && delim != '[' {
			return false
		}
		seen := map[string]bool{}
		for decoder.More() {
			if delim == '{' {
				key, err := decoder.Token()
				name, ok := key.(string)
				if err != nil || !ok || seen[strings.ToLower(name)] {
					return false
				}
				seen[strings.ToLower(name)] = true
			}
			if !value(depth + 1) {
				return false
			}
		}
		_, err = decoder.Token()
		return err == nil
	}
	if !value(0) {
		return false
	}
	_, err := decoder.Token()
	return err == io.EOF
}
