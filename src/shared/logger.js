export const LOG_PREFIX = '[Bili Plus]';

export function createLogger(scope) {
  const prefix = scope ? `${LOG_PREFIX}[${scope}]` : LOG_PREFIX;
  return {
    warn(...args) {
      console.warn(prefix, ...args);
    },
    error(...args) {
      console.error(prefix, ...args);
    },
  };
}
