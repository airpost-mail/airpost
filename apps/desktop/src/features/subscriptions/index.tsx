// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Airpost contributors

// The Subscriptions section: senders of list mail across the accounts (`subscriptions.list`),
// with unsubscribe, archive-all and view-mail actions per sender.
import React from 'react';
import { ipcRenderer } from 'electron';
import { NavRailItem, updateSectionMenu } from '../../components/nav-rail';
import WorkspaceStore from '../../data/stores/workspace';
import ComponentRegistry from '../../packages/component-registry';
import * as Actions from '../../data/actions';
import { localized } from '../../intl/localize';
import { Store } from './store';
import { SubscriptionDetail, SubscriptionsList, SubscriptionsToolbar } from './views';

const subscriptionsMenu: (typeof AppEnv.menu.template)[0] = {
  id: 'Subscriptions',
  label: localized('Subscriptions'),
  submenu: [{ label: localized('Refresh'), command: 'subscriptions:refresh' }],
};

let _wasShowing = false;

function onWorkspaceChanged() {
  updateSectionMenu(WorkspaceStore.Sheet.Subscriptions, subscriptionsMenu);
  const showing = WorkspaceStore.rootSheet() === WorkspaceStore.Sheet.Subscriptions;
  // Counts move as mail arrives and is archived, so each visit reads them again.
  if (showing && !_wasShowing) Store.refresh();
  _wasShowing = showing;
}

// Sent by the main process for application:show-subscriptions.
function onShowSubscriptions() {
  if (WorkspaceStore.rootSheet() !== WorkspaceStore.Sheet.Subscriptions) {
    Actions.selectRootSheet(WorkspaceStore.Sheet.Subscriptions);
  } else if (WorkspaceStore.topSheet() === WorkspaceStore.Sheet.Preferences) {
    Actions.popSheet();
  }
}

const SubscriptionsNavRailItem = () => (
  <NavRailItem
    label={localized('Subscriptions')}
    iconName="subscriptions.png"
    command="application:show-subscriptions"
    isActive={() =>
      WorkspaceStore.rootSheet() === WorkspaceStore.Sheet.Subscriptions &&
      WorkspaceStore.topSheet() !== WorkspaceStore.Sheet.Preferences
    }
  />
);
SubscriptionsNavRailItem.displayName = 'SubscriptionsNavRailItem';

let _unlistenWorkspace: (() => void) | null = null;
let _commands: { dispose: () => void } | null = null;

export function activate() {
  WorkspaceStore.defineSheet(
    'Subscriptions',
    // Silent: Mail stays the section the window opens on.
    { root: true, silent: true },
    {
      list: ['SubscriptionsList', 'SubscriptionsDetail'],
      split: ['SubscriptionsList', 'SubscriptionsDetail'],
    }
  );
  ComponentRegistry.register(SubscriptionsToolbar, {
    location: WorkspaceStore.Location.SubscriptionsList.Toolbar,
  });
  ComponentRegistry.register(SubscriptionsList, {
    location: WorkspaceStore.Location.SubscriptionsList,
  });
  ComponentRegistry.register(SubscriptionDetail, {
    location: WorkspaceStore.Location.SubscriptionsDetail,
  });
  ComponentRegistry.register(SubscriptionsNavRailItem, { role: 'NavRail:Item' });

  _commands = AppEnv.commands.add(document.body, {
    'subscriptions:refresh': () => Store.refresh(),
  });
  _unlistenWorkspace = WorkspaceStore.listen(onWorkspaceChanged);
  ipcRenderer.on('show-subscriptions', onShowSubscriptions);
}

export function deactivate() {
  ComponentRegistry.unregister(SubscriptionsToolbar);
  ComponentRegistry.unregister(SubscriptionsList);
  ComponentRegistry.unregister(SubscriptionDetail);
  ComponentRegistry.unregister(SubscriptionsNavRailItem);
  _commands?.dispose();
  _commands = null;
  _unlistenWorkspace?.();
  _unlistenWorkspace = null;
  updateSectionMenu(null, subscriptionsMenu);
  ipcRenderer.removeListener('show-subscriptions', onShowSubscriptions);
}
