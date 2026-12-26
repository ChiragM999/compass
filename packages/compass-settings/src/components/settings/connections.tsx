import React from 'react';
import SettingsList from './settings-list';
import { SettingsGroup } from './settings-group';

const networkFields = ['networkCompression'] as const;
const kerberosFields = ['showKerberosPasswordField'] as const;
const oidcFields = [
  'browserCommandForOIDCAuth',
  'showOIDCDeviceAuthFlow',
  'persistOIDCTokens',
] as const;

export const connectionsFields = [
  ...networkFields,
  ...kerberosFields,
  ...oidcFields,
] as const;

export const ConnectionsSettings: React.FunctionComponent = () => {
  return (
    <div data-testid="connections-settings">
      <SettingsGroup title="Network">
        <SettingsList fields={networkFields} />
      </SettingsGroup>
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
