import { AsyncLocalStorage } from 'node:async_hooks';
import type { AccountScope } from '@prisma/client';

export interface RequestActorContext {
  id: string;
  role: string;
  name: string | null;
  provinceId: string | null;
  wardId: string | null;
  clubId: string | null;
  scopeLevel: AccountScope | null;
}

export interface RequestContextState {
  requestId: string;
  actor?: RequestActorContext;
}

const storage = new AsyncLocalStorage<RequestContextState>();

/**
 * Request-scoped AsyncLocalStorage propagating `requestId` and the
 * authenticated actor into async services (such as AuditService) without
 * importing HTTP-layer classes into domain services.
 */
export const requestContext = {
  run(state: RequestContextState, fn: () => void): void {
    storage.run(state, fn);
  },

  get(): RequestContextState | undefined {
    return storage.getStore();
  },

  setActor(actor: RequestActorContext): void {
    const store = storage.getStore();
    if (store !== undefined) {
      store.actor = actor;
    }
  },
};
