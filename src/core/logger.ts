/** JSON-lines logger. Callers pass ids and reason codes only, never mail or transaction content. */
export function createLogger(write: (line: string) => void = (l) => process.stdout.write(l + '\n')) {
  return (message: string, fields: Record<string, unknown> = {}): void => {
    write(JSON.stringify({ time: new Date().toISOString(), message, ...fields }));
  };
}
