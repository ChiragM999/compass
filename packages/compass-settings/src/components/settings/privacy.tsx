import React from 'react';
import { Link } from '@mongodb-js/compass-components';
import type { UserConfigurablePreferences } from '@mongodb-js/compass-preferences-model';
import SettingsList from './settings-list';

const fields = [
  'autoUpdates',
  'enableMaps',
  'trackUsageStatistics',
  'enableFeedbackPanel',
] satisfies readonly (keyof UserConfigurablePreferences)[];

export const privacyFields = fields.filter(
  (field) =>
    (field !== 'autoUpdates' ||
      !process.versions?.electron ||
      !!process.env.HADRON_AUTO_UPDATE_ENDPOINT_OVERRIDE) &&
    (field !== 'trackUsageStatistics' ||
      process.env.COMPASS_DISABLE_TELEMETRY !== '1')
);

export const PrivacySettings: React.FunctionComponent = () => {
  return (
    <div data-testid="privacy-settings">
      <div>
        To enhance the user experience, you can enable integration with 3rd
        party services, which requires external network requests. Please choose
        from the settings below:
      </div>
      <SettingsList fields={privacyFields} />
      <div>
        With any of these options, none of your personal information or stored
        data will be submitted.
        <br />
        Learn more:&nbsp;
        <Link href="https://www.mongodb.com/legal/privacy-policy">
          MongoDB Privacy Policy
        </Link>
      </div>
    </div>
  );
};

export default PrivacySettings;
