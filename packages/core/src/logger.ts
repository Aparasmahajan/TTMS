/**
 * Minimal structured logger. Every request logs tenant, user, route, duration and the
 * time it spent waiting on the write queue.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function currentLevel(): number {
  const configured = (process.env.LOG_LEVEL ?? 'info').toLowerCase() as LogLevel;
  return LEVELS[configured] ?? LEVELS.info;
}

function emit(level: LogLevel, fields: Record<string, unknown>, message: string): void {
  if (LEVELS[level] < currentLevel()) return;
  const line = { level, time: new Date().toISOString(), msg: message, ...fields };
  const serialized = JSON.stringify(line, (_key, value) =>
    value instanceof Error ? { name: value.name, message: value.message, stack: value.stack } : value,
  );
  if (level === 'error') process.stderr.write(serialized + '\n');
  else process.stdout.write(serialized + '\n');
}

type LogArgs = [message: string] | [fields: Record<string, unknown>, message: string];

function normalise(args: LogArgs): [Record<string, unknown>, string] {
  if (args.length === 1) return [{}, args[0]];
  return [args[0], args[1]];
}

export const logger = {
  debug: (...args: LogArgs) => emit('debug', ...normalise(args)),
  info: (...args: LogArgs) => emit('info', ...normalise(args)),
  warn: (...args: LogArgs) => emit('warn', ...normalise(args)),
  error: (...args: LogArgs) => emit('error', ...normalise(args)),
  /** Cross-tenant access attempts are security events, not ordinary errors. */
  security: (fields: Record<string, unknown>, message: string) =>
    emit('error', { ...fields, security: true }, message),
};
