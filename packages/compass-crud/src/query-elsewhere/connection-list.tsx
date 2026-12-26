import React, { useId, useRef, useState } from 'react';
import {
  css,
  cx,
  palette,
  spacing,
  thinScrollbarStyles,
  useDarkMode,
} from '@mongodb-js/compass-components';
import type { Target } from './store';

const ROW_HEIGHT = 36;
const MAX_ROWS = 7;
const TYPING_PAUSE_MS = 700;

const searchStyles = css({
  display: 'block',
  width: '100%',
  height: 32,
  padding: `0 ${spacing[300]}px`,
  marginBottom: spacing[100],
  border: '1px solid transparent',
  borderRadius: 7,
  outline: 0,
  fontFamily: 'inherit',
  fontSize: 13,
  color: palette.black,
  backgroundColor: palette.gray.light3,
  '&::placeholder': { color: palette.gray.dark1 },
  '&:focus': { borderColor: palette.blue.base },
});

const searchDarkModeStyles = css({
  color: palette.gray.light2,
  backgroundColor: palette.black,
  '&::placeholder': { color: palette.gray.light1 },
  '&:focus': { borderColor: palette.blue.light1 },
});

const listStyles = css({
  maxHeight: MAX_ROWS * ROW_HEIGHT,
  overflowY: 'auto',
});

// A search must not move the fields below the list
const searchedListStyles = css({
  height: MAX_ROWS * ROW_HEIGHT,
});

const rowStyles = css({
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  gap: spacing[200],
  height: ROW_HEIGHT,
  padding: `0 ${spacing[300]}px`,
  fontSize: 13,
  cursor: 'pointer',
  '& > span': { position: 'relative', pointerEvents: 'none' },
});

// The radio is the whole row, so it needs no second box around it
const radioStyles = css({
  appearance: 'none',
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  margin: 0,
  borderRadius: 7,
  cursor: 'inherit',
  '&:hover': { backgroundColor: palette.gray.light3 },
  '&:checked': { backgroundColor: palette.green.light3 },
  '&:focus-visible': {
    outline: `2px solid ${palette.blue.base}`,
    outlineOffset: -2,
  },
});

const radioDarkModeStyles = css({
  '&:hover': { backgroundColor: palette.gray.dark3 },
  '&:checked': { backgroundColor: palette.green.dark3 },
  '&:focus-visible': { outlineColor: palette.blue.light1 },
});

const disconnectedStyles = css({ cursor: 'not-allowed' });

const dotStyles = css({
  flex: 'none',
  width: 9,
  height: 9,
  borderRadius: '50%',
  backgroundColor: palette.gray.base,
});

const connectedDotStyles = css({ backgroundColor: palette.green.dark1 });
const connectedDotDarkModeStyles = css({ backgroundColor: palette.green.base });

const nameStyles = css({
  flex: 1,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

const secondaryStyles = css({ color: palette.gray.dark1 });
const secondaryDarkModeStyles = css({ color: palette.gray.light1 });
const noteStyles = css({ flex: 'none', fontSize: 12 });
const emptyStyles = css({ padding: `${spacing[200]}px ${spacing[300]}px` });

type ConnectionListProps = {
  targets: Target[];
  sourceId: string;
  selectedId: string | null;
  onSelect: (connectionId: string) => void;
};

export const ConnectionList: React.FunctionComponent<ConnectionListProps> = ({
  targets,
  sourceId,
  selectedId,
  onSelect,
}) => {
  const darkMode = useDarkMode();
  const groupName = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const [search, setSearch] = useState('');
  const hasSearch = targets.length > MAX_ROWS;
  const wanted = hasSearch ? search.trim().toLowerCase() : '';
  const matches = targets.filter(({ name }) =>
    name.toLowerCase().includes(wanted)
  );
  // What will be opened stays visible, also when it does not match
  const rows = targets.filter(
    (target) => target.id === selectedId || matches.includes(target)
  );
  const secondary = cx(secondaryStyles, darkMode && secondaryDarkModeStyles);

  function choose(target: Target | undefined) {
    if (!target) return;
    for (const input of listRef.current?.querySelectorAll('input') ?? []) {
      if (input.value === target.id) input.focus();
    }
    if (target.id !== selectedId) onSelect(target.id);
  }

  function onSearchKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'Enter' || event.key === 'ArrowDown') {
      event.preventDefault();
      const connected = matches.filter((target) => target.connected);
      choose(connected.find(({ id }) => id === selectedId) ?? connected[0]);
    } else if (event.key === 'Escape' && search) {
      event.preventDefault();
      setSearch('');
    }
  }

  function onListKeyDown(event: React.KeyboardEvent) {
    if (
      event.key.length !== 1 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return;
    const isNew = event.timeStamp - typed.current.at > TYPING_PAUSE_MS;
    const text = (isNew ? '' : typed.current.text) + event.key.toLowerCase();
    if (text === ' ') return;
    event.preventDefault();
    typed.current = { text, at: event.timeStamp };
    // The same letter again goes to the next name that starts with it
    const isRepeated = [...text].every((letter) => letter === text[0]);
    const start = rows.findIndex(({ id }) => id === selectedId);
    const inOrder = isRepeated
      ? [...rows.slice(start + 1), ...rows.slice(0, start + 1)]
      : rows;
    const prefix = isRepeated ? text[0] : text;
    choose(
      inOrder.find(
        ({ name, connected }) =>
          connected && name.toLowerCase().startsWith(prefix)
      )
    );
  }

  return (
    <div>
      {hasSearch && (
        <input
          className={cx(searchStyles, darkMode && searchDarkModeStyles)}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={onSearchKeyDown}
          placeholder="Search connections"
          aria-label="Search connections"
          data-testid="query-elsewhere-search"
        />
      )}
      <div
        ref={listRef}
        role="radiogroup"
        aria-label="Connection"
        tabIndex={-1}
        className={cx(
          listStyles,
          hasSearch && searchedListStyles,
          thinScrollbarStyles
        )}
        onKeyDown={onListKeyDown}
        data-testid="target-connections"
      >
        {rows.map(({ id, name, connected }) => (
          <label
            key={id}
            className={cx(rowStyles, !connected && disconnectedStyles)}
          >
            <input
              type="radio"
              name={groupName}
              value={id}
              checked={id === selectedId}
              // Keeps the focus when the chosen connection is lost
              disabled={!connected && id !== selectedId}
              aria-disabled={!connected}
              onChange={() => onSelect(id)}
              className={cx(radioStyles, darkMode && radioDarkModeStyles)}
              data-testid={`target-connection-${id}`}
            />
            <span
              className={cx(
                dotStyles,
                connected && connectedDotStyles,
                connected && darkMode && connectedDotDarkModeStyles
              )}
            />
            <span
              className={cx(nameStyles, !connected && secondary)}
              title={name}
            >
              {name}
            </span>
            {(!connected || id === sourceId) && (
              <span className={cx(noteStyles, secondary)}>
                {connected ? 'you are here' : 'not connected'}
              </span>
            )}
          </label>
        ))}
        {matches.length === 0 && (
          <div className={cx(emptyStyles, secondary)}>No connection found</div>
        )}
      </div>
    </div>
  );
};
