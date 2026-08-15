import { loadConfig, type Config } from './config.js';
import { logger } from './logger.js';
import { ExcelRepositories } from './repos/excel/repositories.js';
import { SqlRepositories } from './repos/sql/repositories.js';
import type { Repositories } from './repos/types.js';
import { AccessService } from './services/access.service.js';
import { AdminService } from './services/admin.service.js';
import { AuditService } from './services/audit.service.js';
import { AuthService } from './services/auth.service.js';
import { CommentService } from './services/comment.service.js';
import { FilterService } from './services/filter.service.js';
import { IssueService } from './services/issue.service.js';
import { NotificationService } from './services/notification.service.js';
import { ProjectService } from './services/project.service.js';
import { ReportService } from './services/report.service.js';
import { SearchService } from './services/search.service.js';
import { SprintService } from './services/sprint.service.js';
import type { StorageDriver } from './workbook/driver.js';
import { GraphWorkbookDriver } from './workbook/graph-driver.js';
import { LocalXlsxDriver } from './workbook/local-xlsx-driver.js';
import { WorkbookStore } from './workbook/store.js';

/**
 * The composition root. A single factory chooses the storage driver and the repository
 * adapter by environment variable; nothing above this file knows which was chosen.
 */

export function createStorageDriver(config: Config): StorageDriver {
  switch (config.storageDriver) {
    case 'graph':
      return new GraphWorkbookDriver(config);
    case 'local_xlsx':
    default:
      return new LocalXlsxDriver({
        filePath: config.workbookPath,
        backupDir: config.backupDir,
        maxBackups: config.maxBackups,
      });
  }
}

export function createRepositories(store: WorkbookStore, config: Config): Repositories {
  return config.repoAdapter === 'sql' ? new SqlRepositories() : new ExcelRepositories(store);
}

export interface Services {
  access: AccessService;
  audit: AuditService;
  auth: AuthService;
  notifications: NotificationService;
  issues: IssueService;
  projects: ProjectService;
  sprints: SprintService;
  comments: CommentService;
  admin: AdminService;
  search: SearchService;
  reports: ReportService;
  filters: FilterService;
}

export function createServices(repos: Repositories, config: Config): Services {
  const access = new AccessService(repos);
  const audit = new AuditService(repos);
  const notifications = new NotificationService(repos);
  const auth = new AuthService(repos, access, config);
  const issues = new IssueService(repos, access, audit, notifications);
  return {
    access,
    audit,
    auth,
    notifications,
    issues,
    projects: new ProjectService(repos, access, audit),
    sprints: new SprintService(repos, access, audit),
    comments: new CommentService(repos, access, audit, notifications),
    admin: new AdminService(repos, access, audit, auth, notifications),
    search: new SearchService(repos, issues),
    reports: new ReportService(repos, access),
    filters: new FilterService(repos, access),
  };
}

export interface Runtime {
  config: Config;
  store: WorkbookStore;
  repos: Repositories;
  services: Services;
  shutdown(): Promise<void>;
}

export async function createRuntime(overrides?: Partial<Config>): Promise<Runtime> {
  const config = { ...loadConfig(), ...overrides };
  const driver = createStorageDriver(config);
  const store = new WorkbookStore({ driver });
  await store.boot();
  const repos = createRepositories(store, config);
  const services = createServices(repos, config);

  return {
    config,
    store,
    repos,
    services,
    shutdown: () => store.shutdown(),
  };
}

/**
 * Next.js reloads route modules on every edit in development, so the runtime — and with
 * it the single write queue and the authoritative cache — is pinned to the process.
 */
const GLOBAL_KEY = Symbol.for('ttms.runtime');

interface RuntimeGlobal {
  [GLOBAL_KEY]?: Promise<Runtime>;
}

export function getRuntime(overrides?: Partial<Config>): Promise<Runtime> {
  const holder = globalThis as unknown as RuntimeGlobal;
  if (!holder[GLOBAL_KEY]) {
    holder[GLOBAL_KEY] = createRuntime(overrides).catch((error) => {
      // A failed boot must not be cached, or every later request inherits it.
      delete holder[GLOBAL_KEY];
      logger.error({ error }, 'Runtime boot failed');
      throw error;
    });
  }
  return holder[GLOBAL_KEY]!;
}
