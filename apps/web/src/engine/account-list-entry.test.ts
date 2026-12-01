import { describe, expect, it } from 'vitest';
import { accountFromListEntry } from './hooks';

const error = { key: 'ErrorAuthentication', debuginfo: 'refused', retryable: true };
const entry = { accountId: 'a1', email: 'a@x.test', state: 'stopped' as const, error };

describe('accountFromListEntry', () => {
  it('shows no error while the engine retries a stop', () => {
    const a = accountFromListEntry({ ...entry, retryAt: Date.now() + 10_000 } as never);
    expect(a.syncState).toBe('ok');
    expect(a.syncError).toBeNull();
  });

  it('shows a sync error once the engine gives up', () => {
    expect(accountFromListEntry(entry as never).syncState).toBe('sync_error');
  });

  it('shows a sign-in failure when the server refused the credentials', () => {
    expect(accountFromListEntry({ ...entry, authFailed: true } as never).syncState).toBe('invalid');
  });
});
