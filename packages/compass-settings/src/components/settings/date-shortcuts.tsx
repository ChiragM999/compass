import React from 'react';
import { connect } from 'react-redux';
import {
  Button,
  Option,
  Select,
  TextInput,
  css,
  spacing,
} from '@mongodb-js/compass-components';
import {
  DATE_SHORTCUT_LIMIT,
  DATE_SHORTCUT_OFFSET_LIMITS,
  formatDateRange,
  resolveDateRange,
} from '@mongodb-js/compass-preferences-model/provider';
import type { DateShortcuts } from '@mongodb-js/compass-preferences-model/provider';
import type { RootState } from '../../stores';
import {
  changeDateShortcutDraft,
  validateDateShortcutDraft,
  type DateShortcutDraft,
} from '../../stores/settings';
import { SettingsGroup } from './settings-group';

const rowStyles = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
  gap: spacing[200],
  alignItems: 'end',
  marginBlock: spacing[400],
  paddingBottom: spacing[200],
});

const actionsStyles = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: spacing[200],
});

function DateShortcutsSettings({
  saved,
  draft,
  timezone,
  onChange,
}: {
  saved?: DateShortcuts;
  draft?: DateShortcutDraft[];
  timezone?: string;
  onChange: (rows: DateShortcutDraft[]) => void;
}) {
  if (!saved) return null;
  const rows =
    draft ??
    saved.items.map((item, id) => ({
      ...item,
      id,
      start: String(item.start),
      end: String(item.end),
    }));
  const update = (id: number, changed: Partial<DateShortcutDraft>) =>
    onChange(rows.map((row) => (row.id === id ? { ...row, ...changed } : row)));
  const valid = validateDateShortcutDraft(rows);
  const example = valid?.items[0];
  const zone = timezone ?? 'UTC';
  const range = example && resolveDateRange(example, zone, new Date());

  return (
    <SettingsGroup title="Date shortcuts">
      <p>
        Offsets are relative to now. 0 means the start of today, the start of
        this month, or now for hours.
      </p>
      {rows.map(({ id, name, unit, start, end }) => (
        <div
          key={id}
          className={rowStyles}
          role="group"
          aria-label={name || 'New date shortcut'}
        >
          <TextInput
            label="Name"
            value={name}
            maxLength={32}
            onChange={(event) => update(id, { name: event.target.value })}
          />
          <Select
            label="Unit"
            value={unit}
            onChange={(value) => {
              if (value === 'day' || value === 'month' || value === 'hour') {
                update(id, { unit: value });
              }
            }}
          >
            <Option value="day">Calendar days</Option>
            <Option value="month">Calendar months</Option>
            <Option value="hour">Rolling hours</Option>
          </Select>
          <TextInput
            label="From"
            description={`From ${-DATE_SHORTCUT_OFFSET_LIMITS[unit]} to ${DATE_SHORTCUT_OFFSET_LIMITS[unit]}`}
            type="number"
            min={-DATE_SHORTCUT_OFFSET_LIMITS[unit]}
            max={DATE_SHORTCUT_OFFSET_LIMITS[unit]}
            value={start}
            onChange={(event) => update(id, { start: event.target.value })}
          />
          <TextInput
            label="Until"
            type="number"
            min={-DATE_SHORTCUT_OFFSET_LIMITS[unit]}
            max={DATE_SHORTCUT_OFFSET_LIMITS[unit]}
            value={end}
            onChange={(event) => update(id, { end: event.target.value })}
          />
          <Button
            size="small"
            type="button"
            onClick={() => onChange(rows.filter((row) => row.id !== id))}
          >
            Remove
          </Button>
        </div>
      ))}
      {!valid && (
        <p role="status">
          Use unique names, whole-number offsets within the displayed limits,
          and an end after the start. Shortcuts can use up to 4 KiB.
        </p>
      )}
      {example && (
        <p>
          {example.name}{' '}
          {range
            ? formatDateRange(range, zone)
            : 'Cannot resolve this date range.'}
        </p>
      )}
      <div className={actionsStyles}>
        <Button
          size="small"
          type="button"
          disabled={rows.length >= DATE_SHORTCUT_LIMIT}
          onClick={() =>
            onChange([
              ...rows,
              {
                id: Math.max(-1, ...rows.map(({ id }) => id)) + 1,
                name: '',
                unit: 'day',
                start: '-1',
                end: '0',
              },
            ])
          }
        >
          Add shortcut
        </Button>
        <Button size="small" type="button" onClick={() => onChange([])}>
          Reset shortcuts
        </Button>
      </div>
    </SettingsGroup>
  );
}

export default connect(
  ({ settings }: RootState) => ({
    saved: settings.settings.dateShortcuts,
    draft: settings.dateShortcutDraft,
    timezone: settings.settings.timezone,
  }),
  { onChange: changeDateShortcutDraft }
)(DateShortcutsSettings);
