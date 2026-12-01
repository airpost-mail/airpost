import React from 'react';
import { Store, ContactsPerspective } from './store';
import { localized } from '../../intl/localize';
import * as Actions from '../../data/actions';
import { AccountStore } from '../../data/stores/account';
import * as Icons from './svg-icons';
import ListensToFluxStore from '../../components/decorators/listens-to-flux-store';
import BindGlobalCommands from '../../components/bind-global-commands';
import { showGPeopleReadonlyNotice } from './google-support';
import { Button } from '../../components/kit/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/kit/tooltip';

interface AddContactToolbarProps {
  editing: string | 'new' | false;
  perspective: ContactsPerspective;
  focusedId?: string;
}

// The selected account's, or the first account's when the list isn't one account's.
function targetAccount(perspective: ContactsPerspective) {
  if ('accountId' in perspective && perspective.accountId) {
    return AccountStore.accountForId(perspective.accountId);
  }
  return AccountStore.accounts()[0];
}

class AddContactToolbarWithData extends React.Component<AddContactToolbarProps> {
  constructor(props: AddContactToolbarProps) {
    super(props);
  }

  onAdd = () => {
    const acct = targetAccount(this.props.perspective);
    if (!acct) return;
    if (showGPeopleReadonlyNotice(acct.id)) return;

    // From All Contacts or Found in Mail, which take no new contacts, switch to the account's
    // own contacts so the new one is created and shown there.
    const { perspective } = this.props;
    if (!('accountId' in perspective) || perspective.type === 'found-in-mail') {
      Store.setPerspective({ accountId: acct.id, type: 'all', label: localized('All Contacts') });
    }
    Actions.setFocus({ collection: 'contact', item: null });
    Store.setEditing('new');
  };

  render() {
    const { editing, perspective } = this.props;
    const acct = targetAccount(perspective);
    const enabled = editing === false && !!acct;
    const label = acct
      ? localized('New contact in %@', acct.label)
      : localized('Select an account to add a contact.');

    return (
      <div style={{ display: 'flex', order: 1000 }}>
        <BindGlobalCommands
          key={`${enabled}`}
          commands={enabled ? { 'core:add-item': this.onAdd } : {}}
        >
          <Tooltip>
            {/* The span is the trigger: a disabled button takes no pointer events, and the
                tooltip explains why it is disabled. */}
            <TooltipTrigger asChild>
              <span className="btn-new-contact-wrap">
                <Button
                  variant="toolbar"
                  disabled={!enabled}
                  className="btn-new-contact"
                  aria-label={label}
                  onClick={this.onAdd}
                >
                  <Icons.NewPerson />
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>
        </BindGlobalCommands>
      </div>
    );
  }
}

export const AddContactToolbar: React.FunctionComponent<AddContactToolbarProps> =
  ListensToFluxStore(
    ({ editing, perspective }: AddContactToolbarProps) => (
      <AddContactToolbarWithData editing={editing} perspective={perspective} />
    ),
    {
      stores: [Store],
      getStateFromStores: () => ({
        editing: Store.editing(),
        perspective: Store.perspective(),
      }),
    }
  );

AddContactToolbar.displayName = 'AddContactToolbar';
