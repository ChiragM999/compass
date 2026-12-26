import { Icon, IconButton } from '@mongodb-js/compass-components';
import React from 'react';

type ActionButtonProps = {
  onClick: () => void;
};

const justDelegateClick =
  (onClick: () => void) => (event: React.MouseEvent) => {
    event.stopPropagation();
    onClick();
  };

export const FavoriteActionButton = ({ onClick }: ActionButtonProps) => {
  return (
    <IconButton
      data-testid="query-history-button-fav"
      aria-label="Favorite Query"
      title="Favorite Query"
      onClick={justDelegateClick(onClick)}
    >
      <Icon glyph="Favorite" />
    </IconButton>
  );
};

export const CopyActionButton = ({ onClick }: ActionButtonProps) => {
  return (
    <IconButton
      data-testid="query-history-button-copy-query"
      aria-label="Copy Query to Clipboard"
      title="Copy Query to Clipboard"
      onClick={justDelegateClick(onClick)}
    >
      <Icon glyph="Copy" />
    </IconButton>
  );
};

export const DeleteActionButton = ({
  onClick,
  label = 'Delete Query from List',
  disabled,
}: ActionButtonProps & { label?: string; disabled?: boolean }) => {
  return (
    <IconButton
      data-testid="query-history-button-delete-recent"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={justDelegateClick(onClick)}
    >
      <Icon glyph="Trash" />
    </IconButton>
  );
};

export const OpenBulkUpdateActionButton = ({ onClick }: ActionButtonProps) => {
  return (
    <IconButton
      data-testid="query-opens-in-modal-button"
      aria-label="Open in Modal"
      title="Open in Modal"
      onClick={justDelegateClick(onClick)}
    >
      <Icon glyph="OpenNewTab" />
    </IconButton>
  );
};

export const OpenElsewhereActionButton = ({ onClick }: ActionButtonProps) => {
  return (
    <IconButton
      data-testid="query-history-open-elsewhere"
      aria-label="Open in other collection"
      title="Open in other collection"
      onClick={justDelegateClick(onClick)}
    >
      <Icon glyph="OpenNewTab" />
    </IconButton>
  );
};
