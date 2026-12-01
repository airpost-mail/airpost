import React from 'react';
import { localized } from '../../../intl/localize';
import { SettingsRow, SettingsSwitch } from '../../../components/settings';
import { Button } from '../../../components/kit/button';

const KEY = 'core.sync.verboseUntil';

function minutesLeft() {
  const until = Number(AppEnv.config.get(KEY)) || 0;
  return Math.max(0, Math.ceil((until - Date.now()) / 60000));
}

// Preferences > Advanced > Troubleshooting. The supervisor passes the setting to the engine,
// which writes IMAP/SMTP traffic to engine-*.log in the config folder until it runs out.
export function VerboseLoggingRow() {
  const [left, setLeft] = React.useState(minutesLeft);

  React.useEffect(() => {
    const sub = AppEnv.config.onDidChange(KEY, () => setLeft(minutesLeft()));
    const tick = setInterval(() => setLeft(minutesLeft()), 15000);
    return () => {
      sub.dispose();
      clearInterval(tick);
    };
  }, []);

  const on = left > 0;
  return (
    <SettingsRow
      label={localized('Debug mode')}
      description={
        on
          ? localized('On for %@ more min. Mail may sync a bit slower.', `${left}`)
          : localized(
              'Records detailed connection logs for 30 minutes to help track down sync problems.'
            )
      }
    >
      <Button variant="outline" onClick={() => AppEnv.engineBridge.openLogs()}>
        {localized('Show logs')}
      </Button>
      <SettingsSwitch
        checked={on}
        label={localized('Debug mode')}
        onChange={() => AppEnv.engineBridge.toggleVerboseLogging()}
      />
    </SettingsRow>
  );
}
