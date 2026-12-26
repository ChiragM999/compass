import React, { useId, useMemo, useState } from 'react';
import HadronDocument from '@mongodb-js/hadron-document';
import {
  Button,
  Checkbox,
  css,
  cx,
  palette,
  useDarkMode,
  Icon,
  IconButton,
  InteractivePopover,
  Radio,
  RadioGroup,
  spacing,
  TextInput,
  VisuallyHidden,
} from '@mongodb-js/compass-components';
import type { BSONObject, DocumentView } from '../stores/crud-store';
import {
  getChosenFields,
  MAX_CHOSEN_FIELDS,
  resetChosenFields,
  setChosenFields,
  type ChosenFields,
} from '../utils/chosen-fields';
import { quietButtonStyles } from './crud-toolbar-styles';

const menuStyles = css({
  alignItems: 'stretch',
  width: 'min(320px, calc(100vw - 32px))',
  maxHeight: 'min(520px, 70vh)',
  gap: spacing[200],
  padding: spacing[300],
});
const resetStyles = css({
  '--crud-control-hover': 'color-mix(in srgb, currentColor 12%, transparent)',
});
const rowsStyles = css({ overflow: 'auto', minHeight: 0 });
const fieldStyles = css({
  display: 'flex',
  alignItems: 'center',
  minHeight: spacing[600],
  gap: spacing[100],
  '& > :first-child': { flex: 1, minWidth: 0, overflowWrap: 'anywhere' },
});
const headingStyles = css({ fontWeight: 600, margin: `${spacing[200]}px 0` });
const activeFieldsLightStyles = css({
  '&&[aria-disabled="false"]': { color: palette.green.dark2, fontWeight: 600 },
});
const activeFieldsDarkStyles = css({
  '&&[aria-disabled="false"]': { color: palette.green.light1, fontWeight: 600 },
});

function pageFieldNames(docs: readonly (HadronDocument | BSONObject)[]) {
  const names = new Set<string>();
  for (const doc of docs) {
    if (doc instanceof HadronDocument) {
      const source = doc.elements.untouchedSource;
      if (source) {
        for (const key of Object.keys(source)) names.add(key);
      } else {
        for (const element of doc.elements)
          names.add(String(element.currentKey));
      }
    } else {
      for (const key of Object.keys(doc)) names.add(key);
    }
  }
  return names;
}

export function FieldsMenu({
  namespace,
  docs,
  view,
  choice,
  hasProjection,
  hasUnsavedEdits,
}: {
  namespace: string;
  docs: readonly (HadronDocument | BSONObject)[];
  view: DocumentView;
  choice: ChosenFields;
  hasProjection: boolean;
  hasUnsavedEdits: () => boolean;
}) {
  const darkMode = useDarkMode();
  const searchLabelId = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [hasDraft, setHasDraft] = useState(false);
  const group = useId();
  const isJson = view === 'JSON';
  const showMenu = open && !isJson;
  const pageFields = useMemo(
    () => (showMenu ? pageFieldNames(docs) : null),
    [docs, showMenu]
  );
  const chosen = useMemo(() => new Set(choice.fields), [choice.fields]);
  const matches = search.toLowerCase();
  const other: string[] = [];
  if (pageFields) {
    for (const field of pageFields) {
      if (!chosen.has(field) && field.toLowerCase().includes(matches)) {
        other.push(field);
        if (other.length > 200) break;
      }
    }
  }

  const limit = choice.fields.length >= MAX_CHOSEN_FIELDS;
  const only = choice.only && !hasProjection;

  function toggle(field: string) {
    const next = getChosenFields(namespace);
    const fields = next.fields.includes(field)
      ? next.fields.filter((key) => key !== field)
      : [...next.fields, field];
    setChosenFields(namespace, { ...next, fields });
  }

  function move(field: string, offset: number) {
    const next = getChosenFields(namespace);
    const fields = [...next.fields];
    const index = fields.indexOf(field);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= fields.length) return;
    fields.splice(index, 1);
    fields.splice(target, 0, field);
    setChosenFields(namespace, { ...next, fields });
  }

  return (
    <InteractivePopover<HTMLButtonElement>
      open={showMenu}
      setOpen={(next) => {
        if (next) {
          setSearch('');
          setHasDraft(hasUnsavedEdits());
        }
        setOpen(next);
      }}
      preserveOutsideFocus
      justify="end"
      containerClassName={menuStyles}
      trigger={({ ref, onClick, children }) => (
        <>
          <Button
            ref={ref}
            onClick={onClick}
            disabled={isJson}
            title={isJson ? 'JSON always shows the whole document' : undefined}
            aria-label="Fields"
            aria-expanded={showMenu}
            className={cx(
              quietButtonStyles,
              only &&
                (darkMode ? activeFieldsDarkStyles : activeFieldsLightStyles)
            )}
            size="xsmall"
          >
            {only
              ? `${choice.fields.length} ${
                  choice.fields.length === 1 ? 'field' : 'fields'
                }`
              : 'Fields'}
          </Button>
          {showMenu && children}
        </>
      )}
    >
      {showMenu && (
        <>
          <RadioGroup
            aria-label="Shown fields"
            name={group}
            value={choice.only ? 'chosen' : 'all'}
            onChange={(event) => {
              if (hasProjection || hasUnsavedEdits()) return;
              setChosenFields(namespace, {
                ...getChosenFields(namespace),
                only: event.target.value === 'chosen',
              });
            }}
          >
            <Radio value="all" disabled={hasProjection || hasDraft}>
              All fields
            </Radio>
            <Radio value="chosen" disabled={hasProjection || hasDraft}>
              Only chosen
            </Radio>
          </RadioGroup>
          {hasProjection && (
            <div>Your projection decides which fields are shown.</div>
          )}
          {hasDraft && <div>Save or discard your edits first</div>}
          <VisuallyHidden id={searchLabelId}>Search fields</VisuallyHidden>
          <TextInput
            aria-labelledby={searchLabelId}
            placeholder="Search fields"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <div className={rowsStyles}>
            <div className={headingStyles}>Chosen</div>
            {choice.fields.map(
              (field, index) =>
                field.toLowerCase().includes(matches) && (
                  <div className={fieldStyles} key={field}>
                    <Checkbox
                      label={field || '“”'}
                      description={
                        pageFields?.has(field) ? undefined : 'Not on this page'
                      }
                      checked
                      onChange={() => toggle(field)}
                    />
                    <IconButton
                      aria-label={`Move ${field} up`}
                      disabled={index === 0}
                      onClick={() => move(field, -1)}
                    >
                      <Icon glyph="ChevronUp" size="small" />
                    </IconButton>
                    <IconButton
                      aria-label={`Move ${field} down`}
                      disabled={index === choice.fields.length - 1}
                      onClick={() => move(field, 1)}
                    >
                      <Icon glyph="ChevronDown" size="small" />
                    </IconButton>
                  </div>
                )
            )}
            <div className={headingStyles}>Other fields</div>
            {other.slice(0, 200).map((field) => (
              <div
                className={fieldStyles}
                key={field}
                title={limit ? '50 fields at most' : undefined}
              >
                <Checkbox
                  label={field || '“”'}
                  checked={false}
                  disabled={limit}
                  onChange={() => toggle(field)}
                />
              </div>
            ))}
            {other.length > 200 && <div>Type to find more fields</div>}
          </div>
          {choice.saveFailed && (
            <div role="status">
              Could not save. This choice lasts until you close Compass.
            </div>
          )}
          <Button
            size="xsmall"
            className={cx(quietButtonStyles, resetStyles)}
            disabled={hasDraft && choice.only}
            onClick={() => {
              if (!choice.only || !hasUnsavedEdits())
                resetChosenFields(namespace);
            }}
          >
            Reset
          </Button>
        </>
      )}
    </InteractivePopover>
  );
}
