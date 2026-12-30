package teamruntime

import (
	"encoding/json"
	"io"
	"strings"
	"unicode/utf8"

	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
)

// A single provider response either answers the chat or proposes real work.
// The two cases are mutually exclusive; there is no ambiguous action field.
type conversationDecision struct {
	Version int               `json:"version"`
	Answer  string            `json:"answer"`
	Tasks   []projectPlanTask `json:"tasks"`
}

func parseConversationDecision(raw, lead string, roster []chatstore.Agent) (string, []teamdomain.TaskSpec, error) {
	if len(raw) > maxPlanBytes || !utf8.ValidString(raw) || !uniqueJSONKeys([]byte(raw)) {
		return "", nil, ErrPlan
	}
	var decision conversationDecision
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&decision); err != nil || decision.Version != 3 || decision.Tasks == nil {
		return "", nil, ErrPlan
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return "", nil, ErrPlan
	}
	if len(decision.Tasks) == 0 {
		if !validText(decision.Answer, chatstore.MaxCoordinatorReplyBytes) {
			return "", nil, ErrPlan
		}
		return decision.Answer, nil, nil
	}
	if decision.Answer != "" {
		return "", nil, ErrPlan
	}
	encoded, err := json.Marshal(projectPlanDocument{Version: 2, Tasks: decision.Tasks})
	if err != nil {
		return "", nil, ErrPlan
	}
	tasks, err := ParseProjectPlan(string(encoded), lead, roster)
	return "", tasks, err
}
