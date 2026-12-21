import React from 'react';
import { Code } from '@mongodb-js/compass-components';

export function DeviceAuthCode({ userCode }: { userCode: string }) {
  return <Code language="none">{userCode}</Code>;
}
