import React, { useId } from 'react';
import { Subtitle, css, spacing } from '@mongodb-js/compass-components';

const groupStyles = css({
  '& + &': { marginTop: spacing[600] },
});

export const SettingsGroup: React.FunctionComponent<
  React.PropsWithChildren<{ title: string }>
> = ({ title, children }) => {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className={groupStyles}>
      <Subtitle id={id}>{title}</Subtitle>
      {children}
    </div>
  );
};
