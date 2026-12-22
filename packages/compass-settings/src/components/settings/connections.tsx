import React from 'react';
import SettingsList from './settings-list';
import { SettingsGroup } from './settings-group';

const kerberosFields = ['showKerberosPasswordField'] as const;
const oidcFields = [
  'browserCommandForOIDCAuth',
  'showOIDCDeviceAuthFlow',
  'persistOIDCTokens',
] as const;

export const connectionsFields = [...kerberosFields, ...oidcFields] as const;

export const ConnectionsSettings: React.FunctionComponent = () => {
  return (
    <div data-testid="connections-settings">
      <SettingsGroup title="Kerberos">
        <SettingsList fields={kerberosFields} />
      </SettingsGroup>
      <SettingsGroup title="OIDC">
        <SettingsList fields={oidcFields} />
      </SettingsGroup>
    </div>
  );
};

export default ConnectionsSettings;
