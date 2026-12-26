import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  Button,
  Option,
  Select,
  css,
  spacing,
} from '@mongodb-js/compass-components';
import {
  usePreference,
  usePreferencesContext,
} from '@mongodb-js/compass-preferences-model/provider';
import { SettingsGroup } from './settings-group';

const connectionContext = createContext<
  readonly { id: string; title: string }[]
>([]);
export const FieldValueConnectionsProvider = connectionContext.Provider;

const controls = css({
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: spacing[200],
});

const pathStyles = css({ overflowWrap: 'anywhere', margin: 0 });

const sectionStyles = css({
  display: 'grid',
  gap: spacing[300],
  marginBlock: spacing[300],
});

const connectionStyles = css({
  display: 'flex',
  alignItems: 'flex-end',
  gap: spacing[200],
});

const selectStyles = css({ flex: 1, minWidth: 0 });

const statusStyles = css({ margin: 0, minHeight: spacing[500] });

export default function FieldValuesSettings() {
  const { fieldValues } = usePreferencesContext();
  const enabled = usePreference('enableFieldValueFile');
  const connections = useContext(connectionContext);
  const [path, setPath] = useState('');
  const [selected, setSelected] = useState('');
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(false);
  const selectedId = connections.some(({ id }) => id === selected)
    ? selected
    : '';

  useEffect(() => {
    if (!enabled || !fieldValues) return;
    let active = true;
    void fieldValues.path().then(
      (path) => {
        if (active) setPath(path);
      },
      () => {
        if (active) setStatus('Could not resolve the field values path.');
      }
    );
    return () => {
      active = false;
    };
  }, [enabled, fieldValues]);

  if (!enabled || !fieldValues) return null;

  const copy = async (value: string, message: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setStatus(message);
    } catch {
      setStatus('Could not copy to the clipboard.');
    }
  };

  const reload = async () => {
    setLoading(true);
    try {
      const result = await fieldValues.reload();
      switch (result.status) {
        case 'missing':
          setStatus('No values file');
          break;
        case 'invalid':
          setStatus(
            `Invalid values file (${result.reason.replaceAll('-', ' ')}${result.row ? `, collection ${result.row}` : ''})`
          );
          break;
        case 'loaded':
          setStatus(
            `Loaded ${result.fieldCount} ${result.fieldCount === 1 ? 'field' : 'fields'}`
          );
          break;
      }
    } catch {
      setStatus('Could not reload field values.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <SettingsGroup title="Field values">
      <div className={sectionStyles}>
        <p className={pathStyles}>
          Values from this file are offered while you type a filter.
        </p>
        {path && <p className={pathStyles}>{path}</p>}
        <div className={controls}>
          <Button
            type="button"
            disabled={!path}
            onClick={() => void copy(path, 'Path copied')}
          >
            Copy path
          </Button>
          <Button
            type="button"
            disabled={loading}
            onClick={() => void reload()}
          >
            Reload values
          </Button>
        </div>
        <div className={connectionStyles}>
          <Select
            className={selectStyles}
            label="Saved connection"
            placeholder="Select a connection"
            value={selectedId}
            onChange={setSelected}
          >
            {connections.map(({ id, title }) => (
              <Option key={id} value={id}>
                {title}
              </Option>
            ))}
          </Select>
          <Button
            type="button"
            disabled={!selectedId}
            onClick={() => void copy(selectedId, 'Connection ID copied')}
          >
            Copy connection ID
          </Button>
        </div>
        <p role="status" className={statusStyles}>
          {status}
        </p>
      </div>
    </SettingsGroup>
  );
}
