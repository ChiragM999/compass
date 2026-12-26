import React, {
  useCallback,
  useId,
  useMemo,
  useSyncExternalStore,
} from 'react';
import {
  Button,
  Combobox,
  ComboboxOption,
  Link,
  Modal,
  css,
  cx,
  fontFamilies,
  palette,
  spacing,
  thinScrollbarStyles,
  useDarkMode,
} from '@mongodb-js/compass-components';
import type { CollectionTabPluginMetadata } from '@mongodb-js/compass-collection';
import { ReadOnlyCode, prettify } from '@mongodb-js/compass-editor';
import { toJSString } from '@mongodb-js/shell-bson-parser';
import { quietButtonStyles } from '../components/crud-toolbar-styles';
import { ConnectionList } from './connection-list';
import {
  canOpen,
  type ElsewhereQuery,
  type QueryElsewhereState,
  type QueryElsewhereStore,
} from './store';

const CODE_LINE_HEIGHT = 19;
// ReadOnlyCode turns into an editor for longer texts, which does not wrap
const MAX_COLORED_LENGTH = 20_000;

const modalStyles = css({
  width: 440,
  padding: 18,
  borderRadius: 11,
  border: `1px solid ${palette.gray.light2}`,
  fontSize: 13,
  lineHeight: '20px',
  '--crud-control-hover': palette.gray.light2,
});

const modalDarkModeStyles = css({
  borderColor: palette.gray.dark2,
  backgroundColor: palette.gray.dark4,
  '--crud-control-hover': palette.gray.dark3,
});

const titleStyles = css({
  // Leaves room for the close button
  margin: `0 ${spacing[800]}px 10px 0`,
  fontSize: 17,
  lineHeight: '24px',
  fontWeight: 600,
  color: 'inherit',
});

const codeStyles = css({
  marginBottom: spacing[300],
  padding: '8px 11px',
  borderRadius: 7,
  backgroundColor: palette.gray.light3,
  fontFamily: fontFamilies.code,
  fontSize: 12.5,
  lineHeight: `${CODE_LINE_HEIGHT}px`,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
});

const codeDarkModeStyles = css({ backgroundColor: palette.black });

const coloredStyles = css({
  overflow: 'visible',
  padding: 0,
  fontSize: 12.5,
  whiteSpace: 'pre-wrap',
});

const filterStyles = css({
  maxHeight: 5 * CODE_LINE_HEIGHT,
  overflowY: 'auto',
});

const optionsStyles = css({
  display: 'grid',
  gridTemplateColumns: 'max-content minmax(0, 1fr)',
  columnGap: spacing[300],
  margin: `${spacing[100]}px 0 0`,
});

// Every option keeps its own line, a long one scrolls inside of it
const optionStyles = css({
  margin: 0,
  maxHeight: 2 * CODE_LINE_HEIGHT,
  overflowY: 'auto',
});

const fieldsStyles = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: spacing[200],
  marginTop: spacing[300],
});

const fieldStyles = css({
  '& label': {
    fontSize: 12,
    lineHeight: '18px',
    fontWeight: 400,
    color: palette.gray.dark1,
  },
  '& [role="combobox"]': {
    height: 32,
    borderRadius: 7,
    borderColor: 'transparent',
    backgroundColor: palette.gray.light3,
  },
  '& input::placeholder': { color: palette.gray.dark1 },
});

const fieldDarkModeStyles = css({
  '& label': { color: palette.gray.light1 },
  '& [role="combobox"]': { backgroundColor: palette.black },
  '& input::placeholder': { color: palette.gray.light1 },
});

// Always there, so that a message moves nothing
const messageStyles = css({
  display: 'flex',
  gap: spacing[100],
  height: 20,
  margin: `${spacing[200]}px 0`,
  fontSize: 12,
  whiteSpace: 'nowrap',
});

const messageTextStyles = css({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
});

const retryStyles = css({ flex: 'none', fontSize: 12, lineHeight: '20px' });

const secondaryStyles = css({ color: palette.gray.dark1 });
const secondaryDarkModeStyles = css({ color: palette.gray.light1 });
const errorStyles = css({ color: palette.red.base });
const errorDarkModeStyles = css({ color: palette.red.light1 });

const buttonsStyles = css({
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 6,
});

function formatValue(value: unknown): string {
  return prettify(toJSString(value, 0) ?? '', 'javascript-expression');
}

/** The filter as it will stand in the new tab, and the options that are set */
export function formatQuery({ filter, ...options }: ElsewhereQuery) {
  return {
    filter: formatValue(filter ?? {}),
    options: Object.entries(options).map(([name, value]) => ({
      name,
      text: formatValue(value),
    })),
  };
}

type Message = { text: string; isError?: boolean; canRetry?: boolean };

/** The most urgent thing to say, there is room for one line */
export function getMessage({
  sourceId,
  targets,
  connectionId,
  wanted,
  databases,
  database,
  collections,
  collection,
  openError,
  droppedHint,
}: QueryElsewhereState): Message | undefined {
  const selected = targets.find(({ id }) => id === connectionId);
  if (openError) return { text: openError, isError: true };
  if (selected && !selected.connected) {
    return { text: `${selected.name} is not connected.`, isError: true };
  }
  const loadError = databases.error ?? collections.error;
  if (loadError) return { text: loadError, isError: true, canRetry: true };
  if (databases.names.length && !database) {
    return { text: `No database ${wanted.database}. Choose another one.` };
  }
  if (collections.names.length && !collection) {
    return { text: `No collection ${wanted.collection}. Choose another one.` };
  }
  if (droppedHint) {
    return { text: 'Not taken along: hint. The index may not exist there.' };
  }
  if (!targets.some(({ id }) => id !== sourceId)) {
    return {
      text: 'Nothing else is connected. You can pick another collection.',
    };
  }
}

const Code: React.FunctionComponent<{ text: string }> = ({ text }) =>
  text.length > MAX_COLORED_LENGTH ? (
    <>{text}</>
  ) : (
    <ReadOnlyCode
      text={text}
      lineHeight={CODE_LINE_HEIGHT}
      className={coloredStyles}
    />
  );

const NameField: React.FunctionComponent<{
  label: string;
  placeholder: string;
  names: QueryElsewhereState['databases'];
  selected: string | null;
  onChange: (name: string) => void;
  'data-testid': string;
}> = ({
  placeholder,
  names: { names, loading },
  selected,
  onChange,
  ...props
}) => {
  const darkMode = useDarkMode();
  const onSelect = useCallback(
    (name: string | null) => {
      if (name) onChange(name);
    },
    [onChange]
  );
  return (
    <Combobox
      {...props}
      className={cx(fieldStyles, darkMode && fieldDarkModeStyles)}
      size="small"
      placeholder={loading ? 'Loading…' : placeholder}
      value={selected ?? ''}
      onChange={onSelect}
      multiselect={false}
      clearable={false}
      disabled={!names.length}
    >
      {names.map((name) => (
        <ComboboxOption key={name} value={name} displayName={name} />
      ))}
    </Combobox>
  );
};

// The combobox leaves both keys to the browser, which would also run the query
// or close the dialog
function keepKeysInField(event: React.KeyboardEvent) {
  const isMenuOpen = !!event.currentTarget.querySelector(
    '[role="combobox"][aria-expanded="true"]'
  );
  if (event.key === 'Enter' || (event.key === 'Escape' && isMenuOpen)) {
    event.preventDefault();
  }
}

// The Enter that chose the command must not also confirm the dialog it opened
function ignoreHeldEnter(event: React.KeyboardEvent) {
  if (event.key === 'Enter' && event.repeat) event.preventDefault();
}

const OpenedModal: React.FunctionComponent<{
  store: QueryElsewhereStore;
  state: QueryElsewhereState;
}> = ({ store, state }) => {
  const darkMode = useDarkMode();
  const titleId = useId();
  const { query } = state;
  const { filter, options } = useMemo(() => formatQuery(query), [query]);
  const message = getMessage(state);
  const secondary = cx(secondaryStyles, darkMode && secondaryDarkModeStyles);
  return (
    <Modal
      open={state.isOpen}
      setOpen={store.close}
      className={cx(modalStyles, darkMode && modalDarkModeStyles)}
      aria-labelledby={titleId}
      initialFocus='input[type="radio"]:checked'
      data-testid="query-elsewhere-modal"
    >
      <form
        role="presentation"
        onKeyDown={ignoreHeldEnter}
        onSubmit={(event) => {
          event.preventDefault();
          store.openAndRun();
        }}
      >
        <h3 id={titleId} className={titleStyles}>
          Open on another connection
        </h3>
        <div className={cx(codeStyles, darkMode && codeDarkModeStyles)}>
          <div
            className={cx(filterStyles, thinScrollbarStyles)}
            data-testid="query-elsewhere-filter"
          >
            <Code text={filter} />
          </div>
          {options.length > 0 && (
            <dl className={optionsStyles} data-testid="query-elsewhere-options">
              {options.map(({ name, text }) => (
                <React.Fragment key={name}>
                  <dt className={secondary}>{name}</dt>
                  <dd className={cx(optionStyles, thinScrollbarStyles)}>
                    <Code text={text} />
                  </dd>
                </React.Fragment>
              ))}
            </dl>
          )}
        </div>
        <ConnectionList
          key={state.session}
          targets={state.targets}
          sourceId={state.sourceId}
          selectedId={state.connectionId}
          onSelect={store.selectConnection}
        />
        <div
          role="presentation"
          className={fieldsStyles}
          onKeyDown={keepKeysInField}
        >
          <NameField
            label="Database"
            placeholder="Choose a database"
            names={state.databases}
            selected={state.database}
            onChange={store.selectDatabase}
            data-testid="target-database"
          />
          <NameField
            label="Collection"
            placeholder="Choose a collection"
            names={state.collections}
            selected={state.collection}
            onChange={store.selectCollection}
            data-testid="target-collection"
          />
        </div>
        <div className={messageStyles} data-testid="query-elsewhere-message">
          {message && (
            <span
              key={message.text}
              role={message.isError ? 'alert' : 'status'}
              title={message.text}
              className={cx(
                messageTextStyles,
                secondary,
                message.isError && errorStyles,
                message.isError && darkMode && errorDarkModeStyles
              )}
            >
              {message.text}
            </span>
          )}
          {message?.canRetry && (
            <Link
              as="button"
              type="button"
              className={retryStyles}
              onClick={store.retry}
              hideExternalIcon
            >
              Try again
            </Link>
          )}
        </div>
        <div className={buttonsStyles}>
          <Button
            size="small"
            className={quietButtonStyles}
            onClick={store.close}
            data-testid="cancel-button"
          >
            Cancel
          </Button>
          <Button
            size="small"
            variant="primary"
            type="submit"
            disabled={!canOpen(state)}
            data-testid="submit-button"
          >
            Open and run
          </Button>
        </div>
      </form>
    </Modal>
  );
};

const ConnectedModal: React.FunctionComponent<{
  store: QueryElsewhereStore;
}> = ({ store }) => {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  // Nothing to render for a tab that never used it
  return state.sourceId ? <OpenedModal store={store} state={state} /> : null;
};

/** `store` is passed in by `registerCompassPlugin` */
export const QueryElsewhereModal: React.FunctionComponent<
  Pick<CollectionTabPluginMetadata, 'namespace'> & {
    store?: QueryElsewhereStore;
  }
> = ({ store }) => (store ? <ConnectedModal store={store} /> : null);
