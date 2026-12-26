import React, { useEffect, useMemo, useRef, useState } from 'react';
import { connect } from 'react-redux';
import {
  Banner,
  Button,
  Checkbox,
  FileSelector,
  FormModal,
  InfoModal,
  css,
  cx,
  palette,
  spacing,
  thinScrollbarStyles,
  useDarkMode,
  useId,
} from '@mongodb-js/compass-components';
import {
  CompassWebPreferencesAccess,
  usePreference,
  usePreferencesContext,
} from '@mongodb-js/compass-preferences-model/provider';
import type { RootState } from '../stores';
import type { Item } from '../stores/aggregations-queries-items';
import {
  getSavedItemName,
  importSavedItems,
  planImport,
  type ImportResult,
} from '../stores/import-saved-items';
import {
  createBundle,
  getItemKind,
  MAX_BUNDLE_BYTES,
  MAX_BUNDLE_ITEMS,
  MAX_BUNDLE_NAME_LENGTH,
  parseBundle,
  type BundleItem,
  type SkippedItem,
} from '../stores/saved-items-bundle';

const toolbarStyles = css({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'flex-end',
  gap: spacing[200],
  padding: `${spacing[200]}px ${spacing[400]}px`,
});

const listStyles = css({
  listStyle: 'none',
  padding: 0,
  overflowWrap: 'anywhere',
  '& li + li': { marginTop: spacing[200] },
});

const previewBodyStyles = css({
  display: 'flex',
  flexDirection: 'column',
  gap: spacing[300],
  '& > p': { margin: 0 },
});

const previewListStyles = css({
  listStyle: 'none',
  margin: 0,
  padding: `0 ${spacing[100]}px 0 0`,
  maxHeight: 'min(384px, 50vh)',
  minHeight: 0,
  overflow: 'auto',
  overflowWrap: 'anywhere',
});

const previewRowStyles = css({
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: spacing[300],
  padding: '6px 0',
});

const itemStyles = css({ flex: '1 1 auto', minWidth: 0 });
const nameStyles = css({ fontWeight: 500, lineHeight: '18px' });
const detailStyles = css({
  color: 'var(--saved-item-secondary-text)',
  fontSize: 12,
  lineHeight: '18px',
});
const stateStyles = css({
  maxWidth: '45%',
  textAlign: 'right',
});
const lightDetails = css({ '--saved-item-secondary-text': palette.gray.dark1 });
const darkDetails = css({ '--saved-item-secondary-text': palette.gray.light1 });

function PreviewList({ children }: React.PropsWithChildren) {
  const darkMode = useDarkMode();
  return (
    <ul
      aria-label="Saved items"
      className={cx(
        previewListStyles,
        thinScrollbarStyles,
        darkMode ? darkDetails : lightDetails
      )}
    >
      {children}
    </ul>
  );
}

function PreviewRow({
  children,
  state,
}: React.PropsWithChildren<{ state?: React.ReactNode }>) {
  return (
    <li className={previewRowStyles}>
      <div className={itemStyles}>{children}</div>
      {state && <div className={cx(detailStyles, stateStyles)}>{state}</div>}
    </li>
  );
}

function downloadBundle(text: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: 'application/json' })
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = 'compass-saved-items.json';
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

function ExportModal({ items, onClose }: { items: Item[]; onClose(): void }) {
  const [selected, setSelected] = useState(new Set<Item>());
  const [error, setError] = useState('');
  const selection = items.filter((item) => selected.has(item));
  const [skipped, setSkipped] = useState<SkippedItem[]>([]);

  return (
    <FormModal
      open
      title="Export saved items"
      scroll={false}
      bodyClassName={previewBodyStyles}
      submitButtonText={`Export ${selection.length} selected`}
      submitDisabled={selection.length === 0}
      onCancel={onClose}
      onSubmit={() => {
        try {
          const { text, count, skipped } = createBundle(selection);
          if (count > 0) {
            downloadBundle(text);
          }
          if (skipped.length === 0) {
            onClose();
            return;
          }
          setError('');
          setSkipped(skipped);
        } catch {
          setSkipped([]);
          setError(
            'Could not export these items. Check that they fit in a 4 MB file.'
          );
        }
      }}
    >
      <p>
        Names, comments, and query values are readable in the exported file.
      </p>
      {error && <Banner variant="danger">{error}</Banner>}
      {skipped.length > 0 && (
        <Banner variant="warning">
          {skipped.length === selection.length
            ? 'Nothing was exported.'
            : `Exported ${selection.length - skipped.length} of ${selection.length} items.`}
          <ul className={listStyles}>
            {skipped.map(({ name, issue }, index) => (
              <li key={index}>
                {name.slice(0, MAX_BUNDLE_NAME_LENGTH)}: {issue}
              </li>
            ))}
          </ul>
        </Banner>
      )}
      {selection.length === MAX_BUNDLE_ITEMS && (
        <p>A file can contain up to {MAX_BUNDLE_ITEMS} items.</p>
      )}
      <PreviewList>
        {items.map((item) => {
          const { namespace, type, name } = getSavedItemName(item);
          const kind =
            type === 'aggregation'
              ? 'Pipeline'
              : type === 'updatemany'
                ? 'Update'
                : 'Query';
          const tooLong = name.length > MAX_BUNDLE_NAME_LENGTH;
          return (
            <PreviewRow
              key={`${type}:${item.id}`}
              state={tooLong && 'Name is longer than 200 characters'}
            >
              <Checkbox
                label={
                  <span className={nameStyles}>
                    {name.slice(0, MAX_BUNDLE_NAME_LENGTH)}
                  </span>
                }
                description={`${namespace} · ${kind}`}
                bold={false}
                checked={selected.has(item)}
                disabled={
                  tooLong ||
                  (selected.size >= MAX_BUNDLE_ITEMS && !selected.has(item))
                }
                onChange={(event) => {
                  const checked = event.target.checked;
                  setSkipped([]);
                  setSelected((current) => {
                    const next = new Set(current);
                    if (checked) {
                      next.add(item);
                    } else {
                      next.delete(item);
                    }
                    return next;
                  });
                }}
              />
            </PreviewRow>
          );
        })}
      </PreviewList>
    </FormModal>
  );
}

function ImportSummary({ result }: { result: ImportResult }) {
  return (
    <>
      <p>
        {result.saved.length} saved, {result.skipped.length} skipped,{' '}
        {result.failed.length} failed.
      </p>
      {result.saved.length > 0 && <p>Saved items</p>}
      <ul className={listStyles}>
        {result.saved.map((name, index) => (
          <li key={index}>{name}</li>
        ))}
      </ul>
      {result.failed.length > 0 && <p>Could not save</p>}
      <ul className={listStyles}>
        {result.failed.map((name, index) => (
          <li key={index}>{name}</li>
        ))}
      </ul>
    </>
  );
}

type Props = {
  items: Item[];
  saveCopies: (
    rows: ReturnType<typeof planImport>,
    signal: AbortSignal
  ) => Promise<ImportResult>;
};

function SavedItemsFileActions({ items, saveCopies }: Props) {
  const enabled = usePreference('enableImportExport');
  const myQueriesEnabled = usePreference('enableMyQueries');
  const preferences = usePreferencesContext();
  const inputId = useId();
  const operation = useRef<AbortController | null>(null);
  const [isReading, setIsReading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [exportItems, setExportItems] = useState<Item[] | null>(null);
  const [importItems, setImportItems] = useState<BundleItem[] | null>(null);
  const [rename, setRename] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState('');

  useEffect(() => () => operation.current?.abort(), []);

  const rows = useMemo(
    () =>
      importItems
        ? planImport(
            importItems,
            items.map(getSavedItemName),
            rename ? 'rename' : 'skip'
          ).map((row) => ({ ...row, kind: getItemKind(row.item) }))
        : [],
    [importItems, items, rename]
  );
  const hasConflicts = rows.some(
    ({ item, name, issue }) => !issue && item.name !== name
  );

  if (
    !enabled ||
    !myQueriesEnabled ||
    preferences instanceof CompassWebPreferencesAccess
  ) {
    return null;
  }

  async function readFile(file: File) {
    const controller = new AbortController();
    operation.current = controller;
    setIsReading(true);
    try {
      if (file.size > MAX_BUNDLE_BYTES) {
        throw new Error('The saved items file is larger than 4 MB.');
      }
      const contents = await file
        .slice(0, MAX_BUNDLE_BYTES)
        .text()
        .catch(() => {
          throw new Error('Could not read the saved items file.');
        });
      if (controller.signal.aborted) {
        return;
      }
      setImportItems(parseBundle(contents));
      setRename(false);
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(
          err instanceof Error
            ? err.message
            : 'Could not read the saved items file.'
        );
      }
    } finally {
      if (!controller.signal.aborted) {
        setIsReading(false);
      }
    }
  }

  async function importCopies() {
    if (operation.current && isSaving) {
      return;
    }
    const controller = new AbortController();
    operation.current = controller;
    setIsSaving(true);
    try {
      const result = await saveCopies(rows, controller.signal);
      if (!controller.signal.aborted) {
        setImportItems(null);
        setResult(result);
      }
    } catch {
      if (!controller.signal.aborted) {
        setImportItems(null);
        setError('Could not start the import. No items were saved.');
      }
    } finally {
      if (!controller.signal.aborted) {
        setIsSaving(false);
      }
    }
  }

  return (
    <div className={toolbarStyles}>
      <FileSelector
        key={String(isReading)}
        id={inputId}
        accept=".json,application/json"
        onSelect={([file]) => {
          if (file) {
            void readFile(file);
          }
        }}
        trigger={({ onClick }) => (
          <Button onClick={onClick} disabled={isReading}>
            Import
          </Button>
        )}
      />
      <Button
        disabled={items.length === 0 || isReading}
        onClick={() => setExportItems(items)}
      >
        Export
      </Button>
      {exportItems && (
        <ExportModal items={exportItems} onClose={() => setExportItems(null)} />
      )}
      {importItems && (
        <FormModal
          open
          title="Import saved items"
          scroll={false}
          bodyClassName={previewBodyStyles}
          submitButtonText={isSaving ? 'Importing…' : 'Import copies'}
          submitDisabled={isSaving || rows.every(({ name }) => name === null)}
          onSubmit={() => void importCopies()}
          onCancel={() => {
            if (!isSaving) {
              setImportItems(null);
            }
          }}
        >
          <p>Review the items before saving copies.</p>
          {hasConflicts && (
            <Checkbox
              label="Rename copies when a name already exists"
              description="Items with conflicting names are skipped by default."
              checked={rename}
              disabled={isSaving}
              onChange={(event) => setRename(event.target.checked)}
            />
          )}
          <PreviewList>
            {rows.map(({ item, name, issue, kind }, index) => {
              const conflict =
                name === null
                  ? 'Skip, name exists'
                  : name !== item.name
                    ? `New name: ${name}`
                    : null;
              return (
                <PreviewRow key={index} state={issue ?? conflict}>
                  <div className={nameStyles}>
                    {item.name.slice(0, MAX_BUNDLE_NAME_LENGTH)}
                  </div>
                  <div className={detailStyles}>
                    {item.namespace} · {kind}
                  </div>
                </PreviewRow>
              );
            })}
          </PreviewList>
        </FormModal>
      )}
      <InfoModal
        open={Boolean(error || result)}
        title={error ? 'Import failed' : 'Import results'}
        onClose={() => {
          setError('');
          setResult(null);
        }}
      >
        {error || (result && <ImportSummary result={result} />)}
      </InfoModal>
    </div>
  );
}

export default connect(
  ({ savedItems }: RootState) => ({ items: savedItems.items }),
  { saveCopies: importSavedItems }
)(SavedItemsFileActions);
