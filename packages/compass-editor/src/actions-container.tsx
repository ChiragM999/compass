import React from 'react';

import { css, cx, spacing } from '@mongodb-js/compass-components';
import { type Action, ActionButton, FormatIcon } from './action-button';

export type ContainerAction = Pick<Action, 'icon' | 'label'> & {
  action: () => boolean | void;
};

type ActionsContainerProps = {
  onCopy?: () => boolean;
  onFormat?: () => boolean;
  customActions?: ContainerAction[];
  className?: string;
  onExpand?: () => void;
  expanded?: boolean;
};

const actionsContainerStyle = css({
  position: 'absolute',
  top: spacing[100],
  right: spacing[100],
  left: spacing[100],
  display: 'none',
  gap: spacing[200],
  pointerEvents: 'none',
});

const expandContainerStyle = css({
  position: 'relative',
  top: -spacing[100],
  left: -spacing[100],
});

const actionsGroupItemSeparator = css({
  flex: '1 0 auto',
  pointerEvents: 'none',
});

export const ActionsContainer = ({
  onCopy,
  onFormat,
  customActions,
  className,
  onExpand,
  expanded,
}: ActionsContainerProps) => {
  return (
    <div
      className={cx(
        'multiline-editor-actions',
        actionsContainerStyle,
        className
      )}
    >
      {onExpand && (
        <div className={expandContainerStyle}>
          <ActionButton
            label={expanded ? 'Collapse all' : 'Expand all'}
            icon={expanded ? 'CaretDown' : 'CaretRight'}
            onClick={onExpand}
            compact
          />
        </div>
      )}
      <span className={actionsGroupItemSeparator}></span>
      {onCopy && (
        <ActionButton label="Copy" icon="Copy" onClick={onCopy}></ActionButton>
      )}
      {onFormat && (
        <ActionButton
          label="Format"
          icon={
            <FormatIcon
              size={/* leafygreen small */ 14}
              role="presentation"
            ></FormatIcon>
          }
          onClick={onFormat}
        ></ActionButton>
      )}
      {customActions &&
        customActions.map((action) => {
          return (
            <ActionButton
              key={action.label}
              icon={action.icon}
              label={action.label}
              onClick={() => action.action()}
            ></ActionButton>
          );
        })}
    </div>
  );
};
