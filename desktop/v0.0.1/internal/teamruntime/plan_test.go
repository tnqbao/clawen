package teamruntime

import (
	"strings"
	"testing"
	"unicode/utf8"
)

const validPlan = `{"version":1,"tasks":[{"id":"inspect","workerAgentId":"worker-a","goal":"Inspect","deliverable":"Report","dependencies":[]},{"id":"review","workerAgentId":"worker-b","goal":"Review","deliverable":"Report","dependencies":["inspect"]}]}`

func TestParsePlan(t *testing.T) {
	tasks, err := ParsePlan(validPlan, "lead", []string{"worker-a", "worker-b"})
	if err != nil || len(tasks) != 2 || tasks[1].Dependencies[0] != "inspect" {
		t.Fatalf("valid plan rejected: %+v %v", tasks, err)
	}

	for name, raw := range map[string]string{
		"prose":              "I assigned tasks " + validPlan,
		"fence":              "```json\n" + validPlan + "\n```",
		"trailing":           validPlan + "{}",
		"self":               strings.Replace(validPlan, "worker-a", "lead", 1),
		"unknown worker":     strings.Replace(validPlan, "worker-a", "unknown", 1),
		"cycle":              strings.Replace(validPlan, `"dependencies":[]`, `"dependencies":["review"]`, 1),
		"unknown dependency": strings.Replace(validPlan, `"dependencies":["inspect"]`, `"dependencies":["missing"]`, 1),
		"duplicate task":     strings.Replace(validPlan, `"id":"review"`, `"id":"inspect"`, 1),
		"duplicate key":      strings.Replace(validPlan, `"version":1`, `"version":0,"version":1`, 1),
		"action field":       strings.Replace(validPlan, `"goal":"Inspect"`, `"goal":"Inspect","command":"rm -rf /"`, 1),
		"version":            strings.Replace(validPlan, `"version":1`, `"version":2`, 1),
		"blank goal":         strings.Replace(validPlan, `"goal":"Inspect"`, `"goal":" "`, 1),
		"oversized":          strings.Repeat(" ", maxPlanBytes) + validPlan,
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := ParsePlan(raw, "lead", []string{"worker-a", "worker-b"}); err == nil {
				t.Fatal("unsafe plan accepted")
			}
		})
	}
}

func TestTeamConversationTitle(t *testing.T) {
	if got := teamConversationTitle("Task", "Inspect\n source"); got != "Task: Inspect source" {
		t.Fatalf("unexpected title %q", got)
	}
	if got := teamConversationTitle("Plan", " "); got != "Plan" {
		t.Fatalf("missing fallback: %q", got)
	}
	if got := teamConversationTitle("Report", strings.Repeat("🐈", 64)); len(got) > 80 || !utf8.ValidString(got) {
		t.Fatalf("unbounded or invalid title %q", got)
	}
}
