import React, { Suspense, lazy } from 'react';
import type { ConnectionFormModal as Modal } from '@mongodb-js/connection-form';

// The form brings the code editor with it, for one field. webpack.config.js puts
// this in place of the form in the dialog that edits a connection
const load = () => import('@mongodb-js/connection-form');

const LazyModal = lazy(async () => ({
  default: (await load()).ConnectionFormModal,
}));

export function preloadConnectionForm(): void {
  load().catch(() => {
    // Opening the form loads it again and shows the error
  });
}

export const ConnectionFormModal: typeof Modal = (props) => (
  <Suspense fallback={null}>
    <LazyModal {...props} />
  </Suspense>
);
