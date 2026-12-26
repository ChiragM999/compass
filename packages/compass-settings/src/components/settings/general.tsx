import React from 'react';
import SettingsList from './settings-list';

export const generalFields = [
  'enableShell',
  'enableShowDialogOnQuit',
  'pollPerformanceInBackground',
  'enableDevTools',
  ...(['darwin', 'win32'].includes(process.platform)
    ? (['installURLHandlers'] as const)
    : []),
] as const;

export const GeneralSettings: React.FunctionComponent = () => {
  return (
    <div data-testid="general-settings">
      <SettingsList fields={generalFields} />
    </div>
  );
};

export default GeneralSettings;
