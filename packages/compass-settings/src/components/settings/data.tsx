import React from 'react';
import SettingsList from './settings-list';
import { SettingsGroup } from './settings-group';

const displayFields = ['timezone', 'legacyUUIDDisplayEncoding'] as const;
const queryFields = ['defaultSortOrder', 'maxTimeMS'] as const;
const namespaceFields = [
  'enableDbAndCollStats',
  'inferNamespacesFromPrivileges',
  'showHiddenNamespaces',
] as const;

export const dataFields = [
  ...displayFields,
  ...queryFields,
  ...namespaceFields,
] as const;

export const DataSettings: React.FunctionComponent = () => {
  return (
    <div data-testid="data-settings">
      <SettingsGroup title="Values">
        <SettingsList fields={displayFields} />
      </SettingsGroup>
      <SettingsGroup title="Queries">
        <SettingsList fields={queryFields} />
      </SettingsGroup>
      <SettingsGroup title="Databases and collections">
        <SettingsList fields={namespaceFields} />
      </SettingsGroup>
    </div>
  );
};

export default DataSettings;
