import Module from 'node:module';
import path from 'node:path';

// Worker bundle bootstrap: the shared collection libraries use the Next.js
// `@/` path alias. Compiled worker output places shared libraries under
// worker/dist/lib, so rewrite `@/...` requires relative to this module before
// any shared module is loaded. This file must be imported first in index.ts.
type ModuleResolverHost = {
  _resolveFilename: (
    this: unknown,
    request: string,
    parent: unknown,
    isMain: boolean,
    options?: unknown
  ) => string;
};

const moduleHost = Module as unknown as ModuleResolverHost;
const originalResolveFilename = moduleHost._resolveFilename;

moduleHost._resolveFilename = function resolveFilename(
  this: unknown,
  request: string,
  parent: unknown,
  isMain: boolean,
  options?: unknown
): string {
  if (typeof request === 'string' && request.startsWith('@/')) {
    const mapped = path.resolve(__dirname, '../../', request.slice(2));
    return originalResolveFilename.call(this, mapped, parent, isMain, options);
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};
