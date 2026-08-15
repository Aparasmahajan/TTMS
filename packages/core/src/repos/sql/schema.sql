-- TTMS — PostgreSQL schema (phase two).
--
-- This DDL is the target of the migration away from the workbook. It exists now, in
-- phase one, so the SqlRepo adapter can be written and tested against the same
-- repository test suite as the Excel adapter, and so the Flyway migrations in
-- /services/api-java mirror something that already works.
--
-- Every table is tenant-scoped and every lookup index leads with tenant_id.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE tenants (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  slug            text NOT NULL UNIQUE,
  plan            text NOT NULL DEFAULT 'pilot',
  logo_url        text,
  default_role_id uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended'))
);

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email         text NOT NULL,
  password_hash text NOT NULL,
  display_name  text NOT NULL,
  avatar_url    text,
  timezone      text NOT NULL DEFAULT 'UTC',
  locale        text NOT NULL DEFAULT 'en',
  status        text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'deactivated')),
  last_login_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- The same email in two tenants is legal; inside one tenant it is not.
  CONSTRAINT users_tenant_email_unique UNIQUE (tenant_id, email)
);
CREATE INDEX users_email_idx ON users (lower(email));

CREATE TABLE roles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key         text NOT NULL,
  name        text NOT NULL,
  description text NOT NULL DEFAULT '',
  is_system   boolean NOT NULL DEFAULT false,
  permissions jsonb NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT roles_tenant_key_unique UNIQUE (tenant_id, key)
);

CREATE TABLE projects (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key              text NOT NULL,
  name             text NOT NULL,
  description      text NOT NULL DEFAULT '',
  lead_user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  issue_counter    integer NOT NULL DEFAULT 0,
  features         jsonb NOT NULL DEFAULT '{}'::jsonb,
  default_assignee text NOT NULL DEFAULT 'unassigned' CHECK (default_assignee IN ('unassigned', 'lead')),
  archived         boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  -- Keys are unique per tenant only. Two tenants may legally choose the same key.
  CONSTRAINT projects_tenant_key_unique UNIQUE (tenant_id, key)
);

CREATE TABLE memberships (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id uuid REFERENCES projects(id) ON DELETE CASCADE,
  role_id    uuid NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX memberships_scope_unique
  ON memberships (tenant_id, user_id, COALESCE(project_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX memberships_project_idx ON memberships (tenant_id, project_id);

CREATE TABLE issue_types (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name        text NOT NULL,
  icon_key    text NOT NULL DEFAULT 'square',
  color_key   text NOT NULL DEFAULT 'neutral',
  is_subtask  boolean NOT NULL DEFAULT false,
  is_epic     boolean NOT NULL DEFAULT false,
  order_index integer NOT NULL DEFAULT 0
);
CREATE INDEX issue_types_project_idx ON issue_types (tenant_id, project_id);

CREATE TABLE statuses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name        text NOT NULL,
  category    text NOT NULL CHECK (category IN ('todo', 'in_progress', 'done')),
  order_index integer NOT NULL DEFAULT 0,
  wip_limit   integer
);
CREATE INDEX statuses_project_idx ON statuses (tenant_id, project_id);

CREATE TABLE transitions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id           uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- '*' means "from anywhere", so this cannot be a foreign key.
  from_status_id       text NOT NULL,
  to_status_id         uuid NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
  name                 text NOT NULL,
  allowed_role_keys    jsonb NOT NULL DEFAULT '[]'::jsonb,
  required_fields      jsonb NOT NULL DEFAULT '[]'::jsonb,
  auto_assign_to_actor boolean NOT NULL DEFAULT false
);
CREATE INDEX transitions_project_idx ON transitions (tenant_id, project_id);

CREATE TABLE sprints (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name         text NOT NULL,
  goal         text NOT NULL DEFAULT '',
  state        text NOT NULL DEFAULT 'future' CHECK (state IN ('future', 'active', 'closed')),
  start_date   timestamptz,
  end_date     timestamptz,
  completed_at timestamptz,
  order_index  integer NOT NULL DEFAULT 0
);
CREATE INDEX sprints_project_idx ON sprints (tenant_id, project_id, state);

CREATE TABLE issues (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id            uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  key                   text NOT NULL,
  type_id               uuid NOT NULL REFERENCES issue_types(id) ON DELETE RESTRICT,
  summary               text NOT NULL,
  description           text NOT NULL DEFAULT '',
  status_id             uuid NOT NULL REFERENCES statuses(id) ON DELETE RESTRICT,
  resolution            text,
  priority              text NOT NULL DEFAULT 'medium'
                          CHECK (priority IN ('highest', 'high', 'medium', 'low', 'lowest')),
  assignee_id           uuid REFERENCES users(id) ON DELETE SET NULL,
  reporter_id           uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  sprint_id             uuid REFERENCES sprints(id) ON DELETE SET NULL,
  parent_id             uuid REFERENCES issues(id) ON DELETE SET NULL,
  epic_id               uuid REFERENCES issues(id) ON DELETE SET NULL,
  story_points          numeric,
  original_estimate_min integer,
  labels                jsonb NOT NULL DEFAULT '[]'::jsonb,
  components            jsonb NOT NULL DEFAULT '[]'::jsonb,
  due_date              date,
  rank                  text NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  resolved_at           timestamptz,
  watchers              jsonb NOT NULL DEFAULT '[]'::jsonb,
  alias_keys            jsonb NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT issues_tenant_key_unique UNIQUE (tenant_id, key),
  CONSTRAINT issues_no_self_parent CHECK (parent_id IS NULL OR parent_id <> id),
  CONSTRAINT issues_no_self_epic CHECK (epic_id IS NULL OR epic_id <> id)
);
CREATE INDEX issues_board_idx ON issues (tenant_id, project_id, status_id, rank);
CREATE INDEX issues_sprint_idx ON issues (tenant_id, sprint_id);
CREATE INDEX issues_assignee_idx ON issues (tenant_id, assignee_id);
CREATE INDEX issues_epic_idx ON issues (tenant_id, epic_id);
CREATE INDEX issues_parent_idx ON issues (tenant_id, parent_id);
CREATE INDEX issues_updated_idx ON issues (tenant_id, updated_at DESC);
-- Real full-text search, which the workbook could only fake with a memory scan.
CREATE INDEX issues_fts_idx ON issues
  USING gin (to_tsvector('english', key || ' ' || summary || ' ' || description));

CREATE TABLE issue_links (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source_issue_id uuid NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  type            text NOT NULL CHECK (type IN ('blocks', 'is_blocked_by', 'relates_to', 'duplicates', 'is_duplicated_by')),
  target_issue_id uuid NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT issue_links_unique UNIQUE (tenant_id, source_issue_id, type, target_issue_id),
  CONSTRAINT issue_links_not_self CHECK (source_issue_id <> target_issue_id)
);
CREATE INDEX issue_links_source_idx ON issue_links (tenant_id, source_issue_id);
CREATE INDEX issue_links_target_idx ON issue_links (tenant_id, target_issue_id);

CREATE TABLE comments (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  issue_id   uuid NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  author_id  uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  body       text NOT NULL DEFAULT '',
  mentions   jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at  timestamptz,
  deleted_at timestamptz
);
CREATE INDEX comments_issue_idx ON comments (tenant_id, issue_id, created_at);

CREATE TABLE saved_filters (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  owner_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id uuid REFERENCES projects(id) ON DELETE CASCADE,
  name       text NOT NULL,
  query      jsonb NOT NULL DEFAULT '{}'::jsonb,
  columns    jsonb NOT NULL DEFAULT '[]'::jsonb,
  shared     boolean NOT NULL DEFAULT false,
  starred_by jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX saved_filters_owner_idx ON saved_filters (tenant_id, owner_id);

CREATE TABLE notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  issue_id   uuid REFERENCES issues(id) ON DELETE CASCADE,
  actor_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  payload    jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_unread_idx ON notifications (tenant_id, user_id, read_at, created_at DESC);

CREATE TABLE audit_log (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  entity    text NOT NULL,
  entity_id text NOT NULL,
  action    text NOT NULL,
  field     text NOT NULL DEFAULT '',
  old_value text NOT NULL DEFAULT '',
  new_value text NOT NULL DEFAULT '',
  at        timestamptz NOT NULL DEFAULT now()
);
-- No yearly rotation here: partitioning replaces the AuditLog_2026 sheet trick.
CREATE INDEX audit_entity_idx ON audit_log (tenant_id, entity, entity_id, at DESC);
CREATE INDEX audit_at_idx ON audit_log (tenant_id, at DESC);

CREATE TABLE refresh_tokens (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  family_id  uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens (tenant_id, user_id);

CREATE TABLE schema_meta (
  key   text PRIMARY KEY,
  value text NOT NULL
);
INSERT INTO schema_meta (key, value) VALUES ('schema_version', '3')
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
