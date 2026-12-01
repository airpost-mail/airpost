import React from 'react';
import { ipcRenderer } from 'electron';
import { NavRailItem, updateSectionMenu } from '../../components/nav-rail';
import WorkspaceStore from '../../data/stores/workspace';
import ComponentRegistry from '../../packages/component-registry';
import * as Actions from '../../data/actions';
import { AccountStore } from '../../data/stores/account';
import { localized } from '../../intl/localize';
import { Dialogs } from '../../platform/app-api';
import { ContactPerspectivesList } from './perspectives-list';
import { ContactDetailToolbar } from './detail-toolbar';
import { AddContactToolbar } from './add-contact-toolbar';
import { ContactList, ContactListSearch } from './list';
import { ContactDetail } from './detail';
import { Store } from './store';
import { exportContactsToFile, importContactsFromFile } from './files';

const contactMenu: (typeof AppEnv.menu.template)[0] = {
  id: 'Contact',
  label: localized('Contact'),
  submenu: [
    {
      label: localized('New Contact'),
      command: 'core:add-item',
    },
    { type: 'separator' },
    {
      label: localized('Import vCards...'),
      command: 'contacts:import-vcf',
    },
    {
      label: localized('Export All vCards...'),
      command: 'contacts:export-vcf-all',
    },
    {
      label: localized('Export Selected...'),
      command: 'contacts:export-vcf-selected',
    },
    { type: 'separator' },
    {
      label: localized('Edit Contact'),
      command: 'core:edit-item',
    },
    {
      label: localized('Delete Contact'),
      command: 'core:delete-item',
    },
    { type: 'separator' },
    {
      label: localized('Remove from Group'),
      command: 'core:remove-from-view',
    },
  ],
};

function updateMenus() {
  updateSectionMenu(WorkspaceStore.Sheet.Contacts, contactMenu);
}

// Sent by the main process for application:show-contacts, from the rail, the Window menu or the
// shortcut.
function onShowContacts() {
  if (WorkspaceStore.rootSheet() !== WorkspaceStore.Sheet.Contacts) {
    Actions.selectRootSheet(WorkspaceStore.Sheet.Contacts);
  } else if (WorkspaceStore.topSheet() === WorkspaceStore.Sheet.Preferences) {
    Actions.popSheet();
  }
}

const ContactsNavRailItem = () => (
  <NavRailItem
    label={localized('Contacts')}
    iconName="person.png"
    command="application:show-contacts"
    isActive={() =>
      WorkspaceStore.rootSheet() === WorkspaceStore.Sheet.Contacts &&
      WorkspaceStore.topSheet() !== WorkspaceStore.Sheet.Preferences
    }
  />
);
ContactsNavRailItem.displayName = 'ContactsNavRailItem';

let _unlistenWorkspace: (() => void) | null = null;
let _commandDisposable: { dispose: () => void } | null = null;

function resolveImportAccountId(): string | null {
  const perspective = Store.perspective();
  if ('accountId' in perspective) {
    return perspective.accountId;
  }
  // Unified view: the first account. A Google account's cards become People (contacts.import).
  const account = AccountStore.accounts()[0];
  return account ? account.id : null;
}

export function activate() {
  WorkspaceStore.defineSheet(
    'Contacts',
    // Silent: Mail stays the section the window opens on.
    { root: true, silent: true },
    { split: ['ContactsSidebar', 'ContactsList', 'ContactsDetail'] }
  );

  _commandDisposable = AppEnv.commands.add(document.body, {
    'contacts:import-vcf': () => {
      const accountId = resolveImportAccountId();
      if (accountId) {
        importContactsFromFile(accountId);
      } else {
        Dialogs.showMessageBox(
          {
            type: 'info',
            title: localized('No Account'),
            message: localized('Add an account to import contacts into.'),
            buttons: [localized('OK')],
          },
          'none'
        );
      }
    },
    'contacts:export-vcf-all': () => {
      const contacts = Store.filteredContacts() || [];
      exportContactsToFile(contacts);
    },
  });

  ComponentRegistry.register(ContactPerspectivesList, {
    location: WorkspaceStore.Location.ContactsSidebar,
  });
  ComponentRegistry.register(ContactList, {
    location: WorkspaceStore.Location.ContactsList,
  });
  ComponentRegistry.register(ContactListSearch, {
    location: WorkspaceStore.Location.ContactsList.Toolbar,
  });
  ComponentRegistry.register(ContactDetail, {
    location: WorkspaceStore.Location.ContactsDetail,
  });
  ComponentRegistry.register(ContactDetailToolbar, {
    location: WorkspaceStore.Location.ContactsDetail.Toolbar,
  });
  ComponentRegistry.register(AddContactToolbar, {
    location: WorkspaceStore.Location.ContactsSidebar.Toolbar,
  });
  ComponentRegistry.register(ContactsNavRailItem, { role: 'NavRail:Item' });

  _unlistenWorkspace = WorkspaceStore.listen(updateMenus);
  ipcRenderer.on('show-contacts', onShowContacts);
}

export function deactivate() {
  ComponentRegistry.unregister(ContactPerspectivesList);
  ComponentRegistry.unregister(ContactList);
  ComponentRegistry.unregister(ContactListSearch);
  ComponentRegistry.unregister(ContactDetail);
  ComponentRegistry.unregister(ContactDetailToolbar);
  ComponentRegistry.unregister(AddContactToolbar);
  ComponentRegistry.unregister(ContactsNavRailItem);
  _commandDisposable?.dispose();
  _commandDisposable = null;
  _unlistenWorkspace?.();
  _unlistenWorkspace = null;
  updateSectionMenu(null, contactMenu);
  ipcRenderer.removeListener('show-contacts', onShowContacts);
}
