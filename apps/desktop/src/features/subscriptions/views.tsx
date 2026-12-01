// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Airpost contributors
import React, { useEffect, useRef, useState } from 'react';
import classNames from 'classnames';
import { localized } from '../../intl/localize';
import { formatDate } from '../../intl/date-format';
import { AccountStore } from '../../data/stores/account';
import { ScrollRegion } from '../../components/scroll-region';
import { RetinaImg } from '../../components/retina-img';
import { Button } from '../../components/kit/button';
import { IconButton } from '../../components/kit/icon-button';
import { TextField } from '../../components/kit/text-field';
import { SegmentedControl } from '../../components/kit/segmented-control';
import type { Subscription } from '../../engine/protocol';
import { Store, SubscriptionsFilter } from './store';

/** Re-renders on every store change. */
function useStore() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const unlisten = Store.listen(() => setTick((t) => t + 1));
    return () => {
      unlisten();
    };
  }, []);
}

function shortDate(unixSeconds: number) {
  const d = new Date(unixSeconds * 1000);
  const days = (Date.now() - d.getTime()) / 86_400_000;
  if (days < 1 && d.getDate() === new Date().getDate()) {
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  return formatDate(d, { style: 'medium' });
}

function initials(s: Subscription) {
  const base = (s.name || s.email).replace(/[^\p{L}\p{N} ]/gu, '').trim();
  const words = base.split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? '')).toUpperCase() || '?';
}

const SenderAvatar = ({ s, large }: { s: Subscription; large?: boolean }) => (
  <div className={classNames('subscription-avatar', { large })} aria-hidden="true">
    {initials(s)}
  </div>
);

export const SubscriptionsToolbar = () => {
  useStore();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="subscriptions-toolbar">
      <div className="subscriptions-search">
        <RetinaImg
          className="search-accessory search"
          name="searchloupe.png"
          mode={RetinaImg.Mode.ContentDark}
          onClick={() => input.current?.focus()}
        />
        <TextField
          ref={input}
          value={Store.search()}
          placeholder={localized('Search Subscriptions')}
          onChange={(e) => Store.setSearch(e.currentTarget.value)}
        />
        {Store.search().length > 0 && (
          <IconButton
            size="sm"
            icon="searchclear.png"
            className="search-accessory clear"
            label={localized('Clear search')}
            tooltip={false}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => Store.setSearch('')}
          />
        )}
      </div>
    </div>
  );
};
SubscriptionsToolbar.displayName = 'SubscriptionsToolbar';

const Row = ({ s, selected }: { s: Subscription; selected: boolean }) => {
  const stillSending = Store.stillSending(s);
  return (
    <div
      role="option"
      aria-selected={selected}
      className={classNames('subscription-row', { selected, unread: s.unread > 0 })}
      onClick={() => Store.select(s.email)}
      onDoubleClick={() => Store.viewMail(s)}
    >
      <SenderAvatar s={s} />
      <div className="subscription-row-main">
        <div className="subscription-row-line">
          <span className="subscription-name" dir="auto">
            {s.name || s.email}
          </span>
          <span className="subscription-date">{shortDate(s.lastReceived)}</span>
        </div>
        <div className="subscription-row-line">
          <span className="subscription-email">{s.email}</span>
          <span className="subscription-counts">
            {stillSending && (
              <span className="subscription-badge warning">{localized('Still sending')}</span>
            )}
            {s.unread > 0 && <span className="subscription-badge unread">{s.unread}</span>}
            <span className="subscription-count">{s.count}</span>
          </span>
        </div>
      </div>
    </div>
  );
};

export const SubscriptionsList = () => {
  useStore();
  const visible = Store.visible();
  const selected = Store.selected();
  const counts = Store.counts();

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      Store.moveSelection(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter' && selected) {
      Store.viewMail(selected);
    }
  };

  let body: React.ReactNode;
  if (Store.loading()) {
    body = <div className="subscriptions-empty">{localized('Loading...')}</div>;
  } else if (Store.error()) {
    body = (
      <div className="subscriptions-empty">
        <div>{localized('Couldn’t load subscriptions.')}</div>
        <Button size="sm" variant="outline" onClick={() => Store.refresh()}>
          {localized('Try Again')}
        </Button>
      </div>
    );
  } else if (!visible.length) {
    body = (
      <div className="subscriptions-empty">
        {Store.search()
          ? localized('No matches.')
          : Store.filter() === 'unsubscribed'
            ? localized('You haven’t unsubscribed from anything here yet.')
            : localized('No mailing lists found in your mail.')}
      </div>
    );
  } else {
    body = (
      <div role="listbox" className="subscriptions-rows">
        {visible.map((s) => (
          <Row key={s.email} s={s} selected={selected?.email === s.email} />
        ))}
      </div>
    );
  }

  return (
    <div className="subscriptions-list" tabIndex={0} onKeyDown={onKeyDown}>
      <div className="subscriptions-filter">
        <SegmentedControl<SubscriptionsFilter>
          size="sm"
          label={localized('Show')}
          value={Store.filter()}
          options={[
            ['subscribed', `${localized('Subscribed')} · ${counts.subscribed}`],
            ['unsubscribed', `${localized('Unsubscribed')} · ${counts.unsubscribed}`],
          ]}
          onChange={(v) => Store.setFilter(v)}
        />
      </div>
      <ScrollRegion className="subscriptions-scroll">{body}</ScrollRegion>
    </div>
  );
};
SubscriptionsList.displayName = 'SubscriptionsList';
SubscriptionsList.containerStyles = { minWidth: 280, maxWidth: 520 };

const METHOD_LABELS: { [method: string]: string } = {
  'one-click': localized('In one click'),
  mailto: localized('By sending an email'),
  web: localized('On a web page'),
};

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="subscription-fact">
    <div className="subscription-fact-label">{label}</div>
    <div className="subscription-fact-value">{children}</div>
  </div>
);

export const SubscriptionDetail = () => {
  useStore();
  const s = Store.selected();
  if (!s) {
    return (
      <div className="subscription-detail">
        <div className="subscriptions-empty">{localized('Select a sender.')}</div>
      </div>
    );
  }
  const status = Store.status(s.email);
  const busy = status?.kind === 'busy';
  const unsubscribedAt = Store.unsubscribedAt(s.email);
  const stillSending = Store.stillSending(s);
  const accounts = s.accounts
    .map((id) => AccountStore.accountForId(id)?.emailAddress ?? id)
    .join(', ');
  const how = s.methods[0];

  return (
    <ScrollRegion className="subscription-detail">
      <div className="subscription-detail-content">
        <div className="subscription-hero">
          <SenderAvatar s={s} large />
          <div className="subscription-hero-text">
            <h2 dir="auto">{s.name || s.email}</h2>
            <div className="subscription-hero-email">{s.email}</div>
          </div>
        </div>

        {stillSending && unsubscribedAt !== null && (
          <div className="subscription-notice warning">
            {localized(
              'Still sending: the latest arrived %@, after you unsubscribed on %@.',
              shortDate(s.lastReceived),
              formatDate(new Date(unsubscribedAt * 1000))
            )}
          </div>
        )}

        <div className="subscription-facts">
          <Fact label={localized('Messages')}>{s.count}</Fact>
          <Fact label={localized('Unread')}>{s.unread}</Fact>
          <Fact label={localized('Last received')}>{shortDate(s.lastReceived)}</Fact>
        </div>

        <dl className="subscription-meta">
          <dt>{localized('Unsubscribes')}</dt>
          <dd>{how ? (METHOD_LABELS[how] ?? how) : localized('Not available')}</dd>
          <dt>{s.accounts.length > 1 ? localized('Accounts') : localized('Account')}</dt>
          <dd>{accounts}</dd>
          {unsubscribedAt !== null && (
            <>
              <dt>{localized('Unsubscribed')}</dt>
              <dd>{formatDate(new Date(unsubscribedAt * 1000))}</dd>
            </>
          )}
        </dl>

        <div className="subscription-actions">
          {unsubscribedAt === null ? (
            <Button disabled={busy || !how} onClick={() => Store.unsubscribe(s)}>
              {localized('Unsubscribe')}
            </Button>
          ) : (
            <Button disabled={busy || !how} onClick={() => Store.unsubscribe(s)}>
              {localized('Unsubscribe Again')}
            </Button>
          )}
          <Button variant="outline" disabled={busy} onClick={() => Store.archiveAll(s)}>
            {localized('Archive All')}
          </Button>
          <Button variant="outline" onClick={() => Store.viewMail(s)}>
            {localized('View Mail')}
          </Button>
        </div>

        {status && (
          <div className={classNames('subscription-status', status.kind)}>
            <span>{status.label}</span>
            {status.kind === 'web' && (
              <Button size="sm" variant="outline" onClick={() => Store.markUnsubscribed(s.email)}>
                {localized('Mark as Unsubscribed')}
              </Button>
            )}
          </div>
        )}

        {unsubscribedAt !== null && (
          <Button
            variant="link"
            className="subscription-link"
            onClick={() => Store.markSubscribed(s.email)}
          >
            {localized('Move back to Subscribed')}
          </Button>
        )}
      </div>
    </ScrollRegion>
  );
};
SubscriptionDetail.displayName = 'SubscriptionDetail';
SubscriptionDetail.containerStyles = { minWidth: 360, maxWidth: 100000 };
