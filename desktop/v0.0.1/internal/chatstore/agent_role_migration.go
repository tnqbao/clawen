package chatstore

// Existing profiles become generalists without acquiring project membership.
var migrationV8 = []string{
	`ALTER TABLE agents ADD COLUMN role TEXT NOT NULL DEFAULT 'general' CHECK(role IN ('general','lead','design','code','research','qa','media'))`,
	`ALTER TABLE agents ADD COLUMN skills_json TEXT NOT NULL DEFAULT '["research","analysis","documentation"]' CHECK(json_valid(skills_json) AND json_type(skills_json) = 'array' AND json_array_length(skills_json) <= 18)`,
	`CREATE TABLE project_agents (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        PRIMARY KEY(project_id, agent_id)
    )`,
	`CREATE INDEX project_agents_agent ON project_agents(agent_id, project_id)`,
}
