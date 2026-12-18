export interface LocalParentOriginInput {
  parentUrl: string | null | undefined;
  selfOrigin?: string | null;
  isDev?: boolean;
  allowedOrigins?: string | null;
  allowedPorts?: string | null;
}

function localUrl(value?: string | null): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) &&
      ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname) ? url : null;
  } catch { return null; }
}

function ephemeral(port: number) {
  return port >= 32768 && port <= 65535;
}

export function resolveLocalParentOrigin(input: LocalParentOriginInput): string | null {
  const parent = localUrl(input.parentUrl);
  if (!parent) return null;
  const port = Number(parent.port || (parent.protocol === 'https:' ? 443 : 80));
  const origins = input.allowedOrigins?.trim();
  const ports = input.allowedPorts?.trim();
  if (origins && !origins.split(/[,\s]+/).some(s => localUrl(s)?.origin === parent.origin)) return null;
  if (ports && !ports.split(/[,\s]+/).some(s => /^\d+$/.test(s) && port >= 1 && port <= 65535 && Number(s) === port)) return null;
  if (origins || ports) return parent.origin;

  const self = localUrl(input.selfOrigin);
  if (parent.origin === input.selfOrigin || (self && parent.origin === self.origin)) return null;
  if (port === 18888) return parent.origin;
  // Rehearsal launches both services on OS-assigned ports.
  return input.isDev === true && self && ephemeral(Number(self.port)) && ephemeral(port) ? parent.origin : null;
}
