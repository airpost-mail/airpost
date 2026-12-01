import React from 'react';
import { ipcRenderer } from 'electron';
import { localized } from '../intl/localize';
import ComponentRegistry from '../packages/component-registry';
import WorkspaceStore from '../data/stores/workspace';
import FocusedPerspectiveStore from '../data/stores/focused-perspective';
import { RetinaImg } from './retina-img';
import { InjectedComponentSet } from './injected/component-set';

export const SHOW_NAV_RAIL_CONFIG_KEY = 'core.workspace.showNavRail';

export function isNavRailShown() {
  return AppEnv.config.get(SHOW_NAV_RAIL_CONFIG_KEY) !== false;
}

export function setNavRailShown(shown: boolean) {
  AppEnv.config.set(SHOW_NAV_RAIL_CONFIG_KEY, shown);
}

/**
 * Registers whichever of the View menu's Show / Hide Sections Bar commands applies. Both menu
 * items are `hideWhenDisabled`, so registering one at a time picks the label the menu shows.
 */
export function registerNavRailCommands(shown: boolean) {
  return AppEnv.commands.add(
    document.body,
    shown
      ? { 'navigation:hide-nav-rail': () => setNavRailShown(false) }
      : { 'navigation:show-nav-rail': () => setNavRailShown(true) }
  );
}

interface NavRailItemProps {
  label: string;
  iconName: string;
  /** An application: command, so the rail, the Window menu and the shortcut take one path. */
  command: string;
  isActive: () => boolean;
}

export class NavRailItem extends React.Component<NavRailItemProps, { active: boolean }> {
  static displayName = 'NavRailItem';

  state = { active: this.props.isActive() };

  _unlisteners: (() => void)[] = [];

  componentDidMount() {
    // Mail's active state reads the focused perspective's sheet as well as the workspace's.
    const update = () => this.setState({ active: this.props.isActive() });
    this._unlisteners = [WorkspaceStore.listen(update), FocusedPerspectiveStore.listen(update)];
  }

  componentWillUnmount() {
    this._unlisteners.forEach((unlisten) => unlisten());
  }

  render() {
    const { label, iconName, command } = this.props;
    const { active } = this.state;
    return (
      <button
        className={`btn-icon nav-rail-item${active ? ' active' : ''}`}
        title={label}
        aria-label={label}
        aria-current={active ? 'page' : undefined}
        onClick={() => ipcRenderer.send('command', command)}
      >
        <RetinaImg name={iconName} mode={RetinaImg.Mode.ContentIsMask} />
      </button>
    );
  }
}

type MenuItem = (typeof AppEnv.menu.template)[0];

// Thread and View act on a thread list that's unmounted while another section shows, so a
// section swaps them for its own menu and they come back at their old positions on the way out.
let _sectionMenu: MenuItem | null = null;
let _hiddenMenus: { index: number; item: MenuItem }[] | null = null;

/** Shows `menu` in place of Thread and View, or restores them with null. */
export function setSectionMenu(menu: MenuItem | null) {
  if (menu === _sectionMenu) return;
  let template = AppEnv.menu.template.filter((item) => item !== _sectionMenu);
  if (!menu) {
    for (const { index, item } of _hiddenMenus ?? []) template.splice(index, 0, item);
    _hiddenMenus = null;
  } else {
    if (!_hiddenMenus) {
      const hidden: { index: number; item: MenuItem }[] = [];
      template.forEach((item, index) => {
        if (item.id === 'Thread' || item.id === 'View') hidden.push({ index, item });
      });
      _hiddenMenus = hidden;
      template = template.filter((item) => item.id !== 'Thread' && item.id !== 'View');
    }
    template.splice(template.findIndex((item) => item.id === 'Edit') + 1, 0, menu);
  }
  _sectionMenu = menu;
  AppEnv.menu.template = template;
  AppEnv.menu.update();
}

/** Called on workspace changes by a section with its root sheet and menu. */
export function updateSectionMenu(sheet: unknown, menu: MenuItem) {
  if (WorkspaceStore.rootSheet() === sheet) {
    setSectionMenu(menu);
  } else if (_sectionMenu === menu) {
    setSectionMenu(null);
  }
}

/** Plugins add a section with the `NavRail:Item` role. */
export class NavRail extends React.Component {
  static displayName = 'NavRail';

  render() {
    const hideLabel = localized('Hide Sections Bar');
    return (
      <nav className="nav-rail" aria-label={localized('Sections')}>
        <InjectedComponentSet
          matching={{ role: 'NavRail:Item' }}
          direction="column"
          height="auto"
          containersRequired={false}
        />
        <div className="nav-rail-footer">
          <div className="nav-rail-divider" role="separator" />
          <button
            className="btn-icon nav-rail-item nav-rail-toggle"
            title={hideLabel}
            aria-label={hideLabel}
            onClick={() => setNavRailShown(false)}
          >
            <RetinaImg name="toolbar-icon-toggle-pane.png" mode={RetinaImg.Mode.ContentIsMask} />
          </button>
        </div>
      </nav>
    );
  }
}

/** Stays in the window's bottom-left corner while the rail is hidden. */
export const NavRailRestoreButton = () => {
  const label = localized('Show Sections Bar');
  return (
    <button
      className="btn-icon nav-rail-restore"
      title={label}
      aria-label={label}
      onClick={() => setNavRailShown(true)}
    >
      <RetinaImg name="toolbar-icon-toggle-pane.png" mode={RetinaImg.Mode.ContentIsMask} />
    </button>
  );
};
NavRailRestoreButton.displayName = 'NavRailRestoreButton';

export const MailNavRailItem = () => (
  <NavRailItem
    label={localized('Mail')}
    iconName="inbox.png"
    command="application:show-mail"
    isActive={() =>
      FocusedPerspectiveStore.isShowingMail() &&
      WorkspaceStore.topSheet() !== WorkspaceStore.Sheet.Preferences
    }
  />
);
MailNavRailItem.displayName = 'MailNavRailItem';

ComponentRegistry.register(MailNavRailItem, { role: 'NavRail:Item' });
