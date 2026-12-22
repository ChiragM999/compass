import React from 'react';
import { Link } from '@mongodb-js/compass-components';
import type { UserConfigurablePreferences } from '@mongodb-js/compass-preferences-model';
import SettingsList from './settings-list';
import { SettingsGroup } from './settings-group';

const safetyFields = ['readOnly', 'protectConnectionStrings'] as const;

const networkFields = [
  'autoUpdates',
  'enableMaps',
  'trackUsageStatistics',
  'enableFeedbackPanel',
] satisfies readonly (keyof UserConfigurablePreferences)[];

const shownNetworkFields = networkFields.filter(
  (field) =>
    (field !== 'autoUpdates' ||
      !process.versions?.electron ||
      !!process.env.HADRON_AUTO_UPDATE_ENDPOINT_OVERRIDE) &&
    (field !== 'trackUsageStatistics' ||
      process.env.COMPASS_DISABLE_TELEMETRY !== '1') &&
    (field !== 'enableFeedbackPanel' ||
      !!process.env.HADRON_METRICS_INTERCOM_APP_ID)
);

export const privacyFields = [...safetyFields, ...shownNetworkFields] as const;

export const PrivacySettings: React.FunctionComponent = () => {
  return (
    <div data-testid="privacy-settings">
      <SettingsGroup title="Safety">
        <SettingsList fields={safetyFields} />
      </SettingsGroup>
      <SettingsGroup title="Requests to other services">
        <SettingsList fields={shownNetworkFields} />
        <div>
          With any of these options, none of your personal information or stored
          data will be submitted.
          <br />
          Learn more:&nbsp;
          <Link href="https://www.mongodb.com/legal/privacy-policy">
            MongoDB Privacy Policy
          </Link>
        </div>
      </SettingsGroup>
    </div>
  );
};

export default PrivacySettings;
