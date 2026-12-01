// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Airpost contributors
import BaseStore from '../../data/stores/base';
import EngineEvents from '../../engine/client/events';
import * as Actions from '../../data/actions';
import { IntentTask } from '../../data/tasks/intent';
import FocusedPerspectiveStore from '../../data/stores/focused-perspective';
import { Method, SearchResult, Subscription, SubscriptionsListResult } from '../../engine/protocol';
import { performEngineUnsubscribe } from '../list-unsubscribe/service';
import { localized } from '../../intl/localize';

export type SubscriptionsFilter = 'subscribed' | 'unsubscribed';

/** Unix seconds of each unsubscribe, by lowercased address. */
type UnsubscribedMap = { [email: string]: number };

export type ActionStatus =
  | { kind: 'busy'; label: string }
  | { kind: 'done'; label: string }
  | { kind: 'web'; label: string }
  | { kind: 'error'; label: string };

const UNSUBSCRIBED_KEY = 'subscriptions.unsubscribed';

// Mail a list already had queued can arrive for a day or two after an unsubscribe.
const STILL_SENDING_GRACE_SECONDS = 2 * 24 * 60 * 60;

class SubscriptionsStore extends BaseStore {
  _rows: Subscription[] = [];
  _loading = false;
  _loaded = false;
  _error: string | null = null;
  _filter: SubscriptionsFilter = 'subscribed';
  _search = '';
  _selected: string | null = null;
  _status: { [email: string]: ActionStatus } = {};

  rows() {
    return this._rows;
  }
  loading() {
    return this._loading && !this._loaded;
  }
  error() {
    return this._error;
  }
  filter() {
    return this._filter;
  }
  search() {
    return this._search;
  }
  status(email: string): ActionStatus | undefined {
    return this._status[email];
  }

  unsubscribedMap(): UnsubscribedMap {
    const v = AppEnv.config.get(UNSUBSCRIBED_KEY);
    return v && typeof v === 'object' ? (v as UnsubscribedMap) : {};
  }

  unsubscribedAt(email: string): number | null {
    return this.unsubscribedMap()[email] ?? null;
  }

  /** Mail from the sender newer than the unsubscribe, past the grace period. */
  stillSending(s: Subscription): boolean {
    const at = this.unsubscribedAt(s.email);
    return at !== null && s.lastReceived > at + STILL_SENDING_GRACE_SECONDS;
  }

  visible(): Subscription[] {
    const map = this.unsubscribedMap();
    const q = this._search.trim().toLowerCase();
    return this._rows.filter((s) => {
      const isUnsubscribed = map[s.email] !== undefined;
      if ((this._filter === 'unsubscribed') !== isUnsubscribed) return false;
      return !q || s.email.includes(q) || s.name.toLowerCase().includes(q);
    });
  }

  counts() {
    const map = this.unsubscribedMap();
    const unsubscribed = this._rows.filter((s) => map[s.email] !== undefined).length;
    return { subscribed: this._rows.length - unsubscribed, unsubscribed };
  }

  selected(): Subscription | null {
    const visible = this.visible();
    return visible.find((s) => s.email === this._selected) ?? visible[0] ?? null;
  }

  select(email: string | null) {
    this._selected = email;
    this.trigger();
  }

  /** Moves the selection by `delta` rows in the visible list. */
  moveSelection(delta: number) {
    const visible = this.visible();
    if (!visible.length) return;
    const i = visible.findIndex((s) => s.email === this._selected);
    const next = i === -1 ? 0 : Math.min(visible.length - 1, Math.max(0, i + delta));
    this.select(visible[next].email);
  }

  setFilter(filter: SubscriptionsFilter) {
    this._filter = filter;
    this.trigger();
  }

  setSearch(search: string) {
    this._search = search;
    this.trigger();
  }

  async refresh() {
    if (this._loading) return;
    this._loading = true;
    this.trigger();
    try {
      const r = await EngineEvents.request<SubscriptionsListResult>(Method.SubscriptionsList, {});
      this._rows = r.subscriptions;
      this._error = null;
    } catch (err) {
      this._error = (err as { message?: string })?.message || String(err);
    } finally {
      this._loading = false;
      this._loaded = true;
      this.trigger();
    }
  }

  _setStatus(email: string, status: ActionStatus | null) {
    if (status) this._status[email] = status;
    else delete this._status[email];
    this.trigger();
  }

  markUnsubscribed(email: string, at = Math.floor(Date.now() / 1000)) {
    AppEnv.config.set(UNSUBSCRIBED_KEY, { ...this.unsubscribedMap(), [email]: at });
    this._setStatus(email, null);
  }

  markSubscribed(email: string) {
    const map = { ...this.unsubscribedMap() };
    delete map[email];
    AppEnv.config.set(UNSUBSCRIBED_KEY, map);
    this.trigger();
  }

  /** `messages.unsubscribe` on the sender's newest list message. */
  async unsubscribe(s: Subscription) {
    if (this._status[s.email]?.kind === 'busy') return;
    this._setStatus(s.email, { kind: 'busy', label: localized('Unsubscribing...') });
    const r = await performEngineUnsubscribe({
      accountId: s.unsubscribeAccountId,
      id: s.unsubscribeMessageId,
    });
    if (!r.success) {
      this._setStatus(s.email, {
        kind: 'error',
        label: r.error || localized('Unsubscribe failed'),
      });
    } else if (r.method === 'web') {
      this._setStatus(s.email, {
        kind: 'web',
        label: localized('The unsubscribe page opened in your browser.'),
      });
    } else {
      this.markUnsubscribed(s.email);
    }
  }

  /** Archives every thread with mail from the sender, as one undoable intent. */
  async archiveAll(s: Subscription) {
    this._setStatus(s.email, { kind: 'busy', label: localized('Archiving...') });
    try {
      const r = await EngineEvents.request<SearchResult>(Method.Search, {
        query: `from:${s.email}`,
        grammar: true,
        limit: 1000,
      });
      const threads = r.threads as { id: string; aid: string }[];
      if (!threads.length) {
        this._setStatus(s.email, { kind: 'done', label: localized('Nothing to archive.') });
        return;
      }
      const threadIds = threads.map((t) => t.id);
      Actions.queueTask(
        new IntentTask({
          intent: Method.ThreadsArchive,
          params: { threadIds },
          threadIds,
          accountId: threads[0].aid,
          source: 'Subscriptions',
          taskDescription: localized('Archived mail from %@', s.name || s.email),
        })
      );
      this._setStatus(s.email, {
        kind: 'done',
        label:
          threads.length === 1
            ? localized('Archived 1 thread.')
            : localized('Archived %@ threads.', threads.length),
      });
    } catch (err) {
      this._setStatus(s.email, {
        kind: 'error',
        label: (err as { message?: string })?.message || String(err),
      });
    }
  }

  /** Switches to Mail searching for the sender. */
  viewMail(s: Subscription) {
    FocusedPerspectiveStore.showMail();
    Actions.searchQuerySubmitted(`from:${s.email}`);
  }
}

export const Store = new SubscriptionsStore();
