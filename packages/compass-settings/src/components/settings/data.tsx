import React from 'react';
import SettingsList from './settings-list';
import { SettingsGroup } from './settings-group';
import FieldValuesSettings from './field-values';
import DateShortcutsSettings from './date-shortcuts';
import QueryHistorySettings, { queryHistoryFields } from './query-history';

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
  ...queryHistoryFields,
  'dateShortcuts',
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
      <DateShortcutsSettings />
      <QueryHistorySettings />
      <FieldValuesSettings />
      <SettingsGroup title="Databases and collections">
        <SettingsList fields={namespaceFields} />
      </SettingsGroup>
    </div>
  );
};

export default DataSettings;
