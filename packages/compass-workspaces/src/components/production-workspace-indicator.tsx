import React from 'react';
import {
  Badge,
  BadgeVariant,
  css,
  spacing,
} from '@mongodb-js/compass-components';
import {
  useConnectionInfoForId,
  useProductionProtection,
} from '@mongodb-js/compass-connections/provider';
import { usePreference } from '@mongodb-js/compass-preferences-model/provider';

const indicatorStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[200],
  padding: `${spacing[100]}px ${spacing[400]}px`,
  fontSize: '12px',
});

const statusStyles = css({ flexShrink: 0 });

const connectionNameStyles = css({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export function ProductionWorkspaceIndicator({
  connectionId,
}: {
  connectionId: string | undefined;
}) {
  const enabled = usePreference('enableProductionProtection');
  const protection = useProductionProtection(
    enabled ? connectionId : undefined
  );
  const connection = useConnectionInfoForId(
    protection !== 'off' && enabled ? connectionId : undefined
  );

  if (!enabled || protection === 'off') return null;

  return (
    <div
      className={indicatorStyles}
      data-testid="workspace-production-indicator"
    >
      <Badge variant={BadgeVariant.Red} className={statusStyles}>
        Production
      </Badge>
      <span className={statusStyles}>
        {protection === 'locked' ? (
          'Writes locked'
        ) : (
          <>
            Writes unlocked until{' '}
            <time dateTime={new Date(protection).toISOString()}>
              {new Date(protection).toLocaleTimeString()}
            </time>
          </>
        )}
      </span>
      {connection && (
        <span className={connectionNameStyles} title={connection.title}>
          {connection.title}
        </span>
      )}
    </div>
  );
}
