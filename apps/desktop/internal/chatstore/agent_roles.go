package chatstore

import (
	"fmt"
	"slices"
)

const GeneralRole = "general"

type AgentRole struct {
	ID              string   `json:"id"`
	Label           string   `json:"label"`
	DefaultSkillIDs []string `json:"defaultSkillIds"`
}

type AgentSkill struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Description string `json:"description"`
}

type RoleCatalog struct {
	Roles  []AgentRole  `json:"roles"`
	Skills []AgentSkill `json:"skills"`
}

// AgentRoleCatalog returns a fresh, closed catalog of descriptive capabilities.
// These skills never grant provider permissions or tools.
func AgentRoleCatalog() RoleCatalog {
	return RoleCatalog{
		Roles: []AgentRole{
			{GeneralRole, "General", []string{"research", "analysis", "documentation"}},
			// Keep the stored role ID for existing profiles. It describes skills, not authority.
			{"lead", "Planning", []string{"planning", "delegation", "synthesis"}},
			{"design", "Design", []string{"ui-design", "visual-design", "prototyping"}},
			{"code", "Engineering", []string{"coding", "debugging", "testing", "architecture"}},
			{"research", "Research", []string{"research", "analysis", "documentation"}},
			{"qa", "Quality assurance", []string{"quality-assurance", "code-review", "testing"}},
			{"media", "Media", []string{"video-editing", "creative-direction", "copywriting"}},
		},
		Skills: []AgentSkill{
			{"planning", "Planning", "Break goals into actionable, ordered work."},
			{"delegation", "Delegation", "Match bounded assignments to team members."},
			{"synthesis", "Synthesis", "Integrate findings and report decisions."},
			{"coding", "Coding", "Develop maintainable software implementations."},
			{"debugging", "Debugging", "Investigate causes and propose fixes."},
			{"testing", "Testing", "Design and verify test coverage."},
			{"architecture", "Architecture", "Design extensible system boundaries."},
			{"ui-design", "UI design", "Design clear, accessible interfaces."},
			{"visual-design", "Visual design", "Compose coherent visual assets."},
			{"prototyping", "Prototyping", "Explore and validate interaction concepts."},
			{"research", "Research", "Find and assess relevant evidence."},
			{"analysis", "Analysis", "Evaluate findings and tradeoffs."},
			{"documentation", "Documentation", "Explain decisions and procedures clearly."},
			{"code-review", "Code review", "Assess code quality and regressions."},
			{"quality-assurance", "Quality assurance", "Identify defects and verify acceptance criteria."},
			{"video-editing", "Video editing", "Plan and refine video sequences."},
			{"creative-direction", "Creative direction", "Develop a coherent creative brief."},
			{"copywriting", "Copywriting", "Write clear audience-appropriate text."},
		},
	}
}

func roleByID(id string) (AgentRole, bool) {
	for _, role := range AgentRoleCatalog().Roles {
		if role.ID == id {
			return role, true
		}
	}

	return AgentRole{}, false
}

func ValidSkillID(id string) bool {
	return slices.ContainsFunc(AgentRoleCatalog().Skills, func(skill AgentSkill) bool { return skill.ID == id })
}

func validateSkillIDs(ids []string) error {
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if !ValidSkillID(id) || seen[id] {
			return fmt.Errorf("%w: unknown or duplicate agent skill", ErrInvalid)
		}

		seen[id] = true
	}

	return nil
}

func normalizeRoleSkills(input AgentInput, previous *Agent) (AgentInput, error) {
	if input.Role == "" {
		input.Role = GeneralRole
		if previous != nil {
			input.Role = previous.Role
		}
	}

	role, ok := roleByID(input.Role)
	if !ok {
		return AgentInput{}, fmt.Errorf("%w: unknown agent role", ErrInvalid)
	}

	if input.SkillIDs == nil {
		input.SkillIDs = role.DefaultSkillIDs
		if previous != nil && previous.Role == input.Role {
			input.SkillIDs = previous.SkillIDs
		}
	}

	if err := validateSkillIDs(input.SkillIDs); err != nil {
		return AgentInput{}, err
	}

	input.SkillIDs = append([]string{}, input.SkillIDs...)
	return input, nil
}
