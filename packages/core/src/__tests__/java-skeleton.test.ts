import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PERMISSION_KEYS, ROUTES } from '@ttms/shared';
import { buildEmission } from '../scripts/emit-java.js';
import { TABLES } from '../repos/sql/tables.js';

/**
 * The drift guard for the phase-two skeleton (§14.10).
 *
 * `services/api-java` is generated from three things — the route table, the SQL table
 * metadata and the permission keys — and the whole value of generating it is that it cannot
 * quietly stop matching them. So: re-emit in memory and compare against what is checked in.
 * Adding an operation without running `npm run emit:java` fails here, which is the same
 * arrangement that keeps `contracts/openapi.yaml` honest.
 *
 * What this cannot check is that the Java compiles. It has never been compiled: the machine
 * it was generated on has JDK 8 and Maven 3.0.5, and Spring Boot 3 needs JDK 17+. That
 * limitation is written down in services/api-java/README.md and in pending.md rather than
 * left for someone to discover.
 */

const ROOT = path.resolve(__dirname, '../../../../services/api-java');

function checkedIn(relative: string): string {
  return readFileSync(path.join(ROOT, relative), 'utf8');
}

describe('the generated tree matches the generator', () => {
  const emission = buildEmission();

  it('emits a file for every operation, entity and permission set', () => {
    // A guard against the emission silently collapsing to nothing. Deliberately loose: the
    // count moved by 34 the day array responses stopped getting a wrapper record, and a test
    // that pinned the exact number would have read as a regression.
    expect(emission.size).toBeGreaterThan(120);
    expect([...emission.keys()].filter((file) => file.endsWith('Controller.java'))).toHaveLength(12);
  });

  it('has no file on disk that differs from what the generator produces', () => {
    const differences: string[] = [];
    for (const [relative, expected] of emission) {
      let actual: string;
      try {
        actual = checkedIn(relative);
      } catch {
        differences.push(`${relative}: missing — run \`npm run emit:java\``);
        continue;
      }
      if (actual !== expected) differences.push(`${relative}: differs — run \`npm run emit:java\``);
    }
    expect(differences).toEqual([]);
  });
});

describe('what the skeleton is generated from', () => {
  const emission = buildEmission();
  const paths = [...emission.keys()];

  it('has one controller per tag, and every operation appears in one', () => {
    const tags = new Set(ROUTES.map((route) => route.tag));
    for (const tag of tags) {
      const controller = paths.find((file) => file.endsWith(`/${pascal(tag)}Controller.java`));
      expect(controller, `a controller for the ${tag} tag`).toBeTruthy();
    }

    const controllers = paths.filter((file) => file.endsWith('Controller.java'));
    expect(controllers).toHaveLength(tags.size);

    const source = controllers.map((file) => emission.get(file)!).join('\n');
    for (const route of ROUTES) {
      // The method name is the operationId, so a missing operation is a missing method.
      expect(source, `${route.operationId} in a controller`).toContain(`${camel(route.operationId)}(`);
      expect(source, `the path for ${route.operationId}`).toContain(`"${route.path}"`);
    }
  });

  it('maps each HTTP method onto the matching Spring annotation', () => {
    const source = paths
      .filter((file) => file.endsWith('Controller.java'))
      .map((file) => emission.get(file)!)
      .join('\n');

    // A GET emitted as a @PostMapping would pass the "operation exists" test above.
    for (const route of ROUTES.filter((candidate) => candidate.method === 'get')) {
      const method = source.slice(source.indexOf(`${camel(route.operationId)}(`) - 400);
      expect(method, `${route.operationId} is a GET`).toContain('@GetMapping');
    }
  });

  it('answers 201 where the contract does, and 200 everywhere else', () => {
    const source = paths
      .filter((file) => file.endsWith('Controller.java'))
      .map((file) => emission.get(file)!)
      .join('\n');
    const created = ROUTES.filter((route) => route.successStatus === 201);
    expect(created.length).toBeGreaterThan(0);
    expect((source.match(/@ResponseStatus\(HttpStatus\.CREATED\)/g) ?? []).length).toBe(created.length);
  });

  it('declares an entity and a repository for every SQL table', () => {
    for (const table of Object.values(TABLES)) {
      expect(paths, `an entity for ${table.table}`).toContain(
        `src/main/java/io/ttms/entity/${table.entity}Entity.java`,
      );
      expect(paths, `a repository for ${table.table}`).toContain(
        `src/main/java/io/ttms/repository/${table.entity}Repository.java`,
      );

      const entity = emission.get(`src/main/java/io/ttms/entity/${table.entity}Entity.java`)!;
      expect(entity).toContain(`@Table(name = "${table.table}")`);
      // Every column, so a column added to the SQL side cannot be forgotten here.
      for (const column of Object.keys(table.columns)) {
        expect(entity, `${table.table}.${column}`).toContain(`name = "${column}"`);
      }
    }
  });

  it('types each field from the DDL rather than from the adapter’s column kinds', () => {
    // The adapter calls an id `text` because it lets Postgres cast a string. An entity that
    // did the same would fail Hibernate's `ddl-auto: validate` against a uuid column on the
    // first boot, which is exactly the kind of error a skeleton should not ship with.
    for (const table of Object.values(TABLES)) {
      const entity = emission.get(`src/main/java/io/ttms/entity/${table.entity}Entity.java`)!;
      expect(entity, `${table.table}.id is a UUID`).toContain('private UUID id;');
    }

    // jsonb columns carry the annotation that makes Hibernate treat them as JSON.
    const roles = emission.get('src/main/java/io/ttms/entity/RoleEntity.java')!;
    expect(roles).toContain('@JdbcTypeCode(SqlTypes.JSON)');
    expect(roles).toContain('private String permissions;');

    // And timestamps are times, not strings.
    const users = emission.get('src/main/java/io/ttms/entity/UserEntity.java')!;
    expect(users).toContain('private OffsetDateTime createdAt;');
  });

  it('carries every permission key, spelled exactly as the matrix spells it', () => {
    const permissions = emission.get('src/main/java/io/ttms/security/Permission.java')!;
    for (const key of PERMISSION_KEYS) {
      expect(permissions, key).toContain(`("${key}")`);
    }
    // And nothing beyond them: an extra authority is an authorisation hole.
    expect((permissions.match(/\("[a-z.]+"\)/g) ?? []).length).toBe(PERMISSION_KEYS.length);
  });

  it('copies the Flyway migration from the DDL the repository suite runs against', () => {
    const migration = emission.get('src/main/resources/db/migration/V1__initial_schema.sql')!;
    const ddl = readFileSync(path.resolve(__dirname, '../repos/sql/schema.sql'), 'utf8');

    // Verbatim, not paraphrased: the schema the SqlRepo adapter is tested against is the
    // schema Flyway creates, or the conformance suite proves nothing about phase two.
    expect(migration).toContain(ddl.trimEnd());
    for (const table of Object.values(TABLES)) {
      expect(migration, table.table).toContain(`CREATE TABLE ${table.table}`);
    }
  });

  it('puts every Java file in a directory matching its package declaration', () => {
    for (const [relative, contents] of emission) {
      if (!relative.endsWith('.java')) continue;
      const declared = /^package ([\w.]+);$/m.exec(contents)?.[1];
      expect(declared, `${relative} declares a package`).toBeTruthy();

      const expected = path.posix.dirname(relative.replace('src/main/java/', ''));
      expect(declared!.split('.').join('/'), relative).toBe(expected);
    }
  });

  it('answers an array operation with a list, not a record wrapped around one', () => {
    const issues = emission.get('src/main/java/io/ttms/web/IssuesController.java')!;
    // `{ "data": [...] }` cannot deserialize into an object with a `value` field, so a wrapper
    // record would have been wrong on the wire in a way nothing here would have caught.
    expect(issues).toContain('ResponseEntity<ApiEnvelope<List<IssueView>>> listIssues(');
    expect([...emission.keys()]).not.toContain('src/main/java/io/ttms/dto/ListIssuesResponse.java');

    // An operation that really does answer with an object still gets its record.
    expect([...emission.keys()]).toContain('src/main/java/io/ttms/dto/GetMeResponse.java');
  });

  it('leaves no operation quietly implemented', () => {
    const controllers = paths.filter((file) => file.endsWith('Controller.java'));
    const bodies = controllers.map((file) => emission.get(file)!).join('\n');
    const throwCount = (bodies.match(/throw new UnsupportedOperationException/g) ?? []).length;
    // Every method throws. A skeleton method that returned an empty object would read as an
    // answer, and the contract suite would report a shape failure instead of "not built yet".
    expect(throwCount).toBe(ROUTES.length);
  });
});

function pascal(value: string): string {
  return value
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

function camel(value: string): string {
  const upper = pascal(value);
  return upper.charAt(0).toLowerCase() + upper.slice(1);
}
