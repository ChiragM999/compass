import React, { useState } from 'react';
import { connect } from 'react-redux';
import {
  Button,
  ConfirmationModal,
  FormFieldContainer,
  Option,
  Select,
  TextInput,
  css,
  spacing,
} from '@mongodb-js/compass-components';
import {
  MIN_QUERY_HISTORY_ENTRIES,
  MAX_QUERY_HISTORY_ENTRIES,
} from '@mongodb-js/compass-preferences-model/provider';
import type { RootState } from '../../stores';
import { changeFieldValue, clearQueryHistory } from '../../stores/settings';
import { SettingsGroup } from './settings-group';
import SettingsList from './settings-list';

export const queryHistoryFields: readonly [
  'enableQueryHistory',
  'queryHistoryLimit',
  'queryHistoryKeepValues',
] = ['enableQueryHistory', 'queryHistoryLimit', 'queryHistoryKeepValues'];

const limitPresets = [100, 500, 2_000];
const retentionStyles = css({
  display: 'grid',
  gap: spacing[200],
  marginBlock: spacing[400],
});

function QueryHistorySettings({
  limit,
  onLimitChange,
  onClear,
}: {
  limit?: number;
  onLimitChange: (field: 'queryHistoryLimit', value: number) => void;
  onClear: () => Promise<void>;
}) {
  const [custom, setCustom] = useState(false);
  const [draft, setDraft] = useState<string>();
  const [confirmClear, setConfirmClear] = useState(false);

  if (limit === undefined) {
    return null;
  }
  const showCustom = custom || !limitPresets.includes(limit);
  const draftNumber = Number(draft);
  const invalid =
    draft !== undefined &&
    (!Number.isInteger(draftNumber) ||
      draftNumber < MIN_QUERY_HISTORY_ENTRIES ||
      draftNumber > MAX_QUERY_HISTORY_ENTRIES);

  return (
    <SettingsGroup title="Query history">
      <SettingsList fields={['enableQueryHistory']} />
      <FormFieldContainer className={retentionStyles}>
        <Select
          label="Queries to keep"
          value={showCustom ? 'custom' : String(limit)}
          onChange={(value) => {
            setCustom(value === 'custom');
            setDraft(undefined);
            if (value !== 'custom') {
              onLimitChange('queryHistoryLimit', Number(value));
            }
          }}
        >
          {limitPresets.map((value) => (
            <Option key={value} value={String(value)}>
              {value.toLocaleString()}
            </Option>
          ))}
          <Option value="custom">Custom</Option>
        </Select>
        {showCustom && (
          <TextInput
            label="Custom number of queries"
            description={`From ${MIN_QUERY_HISTORY_ENTRIES} to ${MAX_QUERY_HISTORY_ENTRIES.toLocaleString()}`}
            type="number"
            min={MIN_QUERY_HISTORY_ENTRIES}
            max={MAX_QUERY_HISTORY_ENTRIES}
            required
            value={draft ?? String(limit)}
            state={invalid ? 'error' : 'none'}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => {
              if (draft !== undefined && !invalid) {
                onLimitChange('queryHistoryLimit', draftNumber);
                setDraft(undefined);
              }
            }}
          />
        )}
      </FormFieldContainer>
      <SettingsList fields={['queryHistoryKeepValues']} />
      <Button onClick={() => setConfirmClear(true)}>Clear history</Button>
      {confirmClear && (
        <ConfirmationModal
          open
          title="Clear query history?"
          variant="danger"
          cancelButtonProps={{ onClick: () => setConfirmClear(false) }}
          confirmButtonProps={{
            children: 'Delete',
            onClick: () => {
              setConfirmClear(false);
              void onClear();
            },
          }}
        >
          Delete all automatic query history and recents on this device?
          Favorites stay.
        </ConfirmationModal>
      )}
    </SettingsGroup>
  );
}

export default connect(
  (state: RootState) => ({
    limit: state.settings.settings.queryHistoryLimit,
  }),
  { onLimitChange: changeFieldValue, onClear: clearQueryHistory }
)(QueryHistorySettings);
