import React, { useLayoutEffect, useState } from 'react';
import { DocumentEvents, type Document } from '@mongodb-js/hadron-document';

// Suspense disconnects layout effects (including the virtualizers, AutoSizer
// and row observers) and detaches refs while retaining the mounted DOM.
// A per-instance promise lets the boundary and its retry listeners be collected.
function Freeze({
  visible,
  children,
}: React.PropsWithChildren<{ visible: boolean }>) {
  const [suspended] = useState(() => new Promise<void>(() => undefined));
  if (!visible) throw suspended;
  return <>{children}</>;
}

export function RetainedView({
  visible,
  retain,
  children,
}: React.PropsWithChildren<{ visible: boolean; retain: boolean }>) {
  return visible || retain ? (
    <React.Suspense fallback={null}>
      <Freeze visible={visible}>{children}</Freeze>
    </React.Suspense>
  ) : null;
}

// React 18 leaves passive subscriptions connected under Suspense. Drop the
// hidden tree before a draft can change shared mutable documents. Read-only
// cards also have a passive IntersectionObserver, so don't retain those.
export function useViewRetention(docs: Document[], editable: boolean) {
  const [epoch, setEpoch] = useState(docs);
  const [invalidated, setInvalidated] = useState<Document[]>();
  const invalidate = React.useCallback(() => setInvalidated(docs), [docs]);
  const retain =
    editable && !!docs.length && docs === epoch && invalidated !== docs;

  // Unmount the hidden tree for one commit before retaining the new page.
  // A Table draft can live only in the controller, even before its first edit.
  useLayoutEffect(() => {
    if (epoch === docs) return;
    setEpoch(docs);
    if (invalidated && invalidated !== docs) {
      const previous = new Set(invalidated);
      setInvalidated(docs.some((doc) => previous.has(doc)) ? docs : undefined);
    }
  }, [docs, epoch, invalidated]);

  useLayoutEffect(() => {
    if (!retain) return;
    for (const doc of docs) {
      if (
        doc.editing ||
        doc.markedForDeletion ||
        (!doc.elements.untouchedSource && doc.isModified())
      )
        invalidate();
      doc.on(DocumentEvents.EditingStarted, invalidate);
      doc.on(DocumentEvents.MarkedForDeletion, invalidate);
    }
    return () => {
      for (const doc of docs) {
        doc.off(DocumentEvents.EditingStarted, invalidate);
        doc.off(DocumentEvents.MarkedForDeletion, invalidate);
      }
    };
  }, [docs, invalidate, retain]);
  return { retain, invalidate };
}
