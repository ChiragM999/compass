import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Hook that calls `onSuccess` when an async operation completes successfully.
 * Detects success by watching `isBusy` transition from `true` to `false` with no `error`.
 */
export function useOnAsyncSuccess(
  isBusy: boolean,
  error: string | undefined,
  onSuccess: () => void
): void {
  const prevIsBusyRef = useRef(isBusy);

  useEffect(() => {
    if (prevIsBusyRef.current && !isBusy && !error) {
      onSuccess();
    }
    prevIsBusyRef.current = isBusy;
  }, [isBusy, error, onSuccess]);
}

/**
 * Hook that returns a text change handler for the index definition editor.
 */
export function useIndexDefinitionChange(
  setIndexDefinition: (definition: string) => void,
  onIndexDefinitionEdit: (isEditing: boolean) => void
): (newDefinition: string) => void {
  return useCallback(
    (newDefinition: string) => {
      onIndexDefinitionEdit(true);
      setIndexDefinition(newDefinition);
    },
    [setIndexDefinition, onIndexDefinitionEdit]
  );
}

export type SearchIndexDraft = {
  /** The form it belongs to */
  form: string;
  definition: string;
  name?: string;
};

/**
 * The drawer shows the form of the active tab only, so the form of the other
 * split pane is unmounted. Keeps in `draftRef` what was typed there.
 */
export function useSearchIndexDraft(
  draftRef: React.MutableRefObject<SearchIndexDraft | null> | undefined,
  form: string,
  initialDefinition: string,
  onIndexDefinitionEdit: (isDirty: boolean) => void
) {
  const [restored] = useState(() =>
    draftRef?.current?.form === form ? draftRef.current : null
  );
  const isEdited =
    restored !== null && restored.definition !== initialDefinition;
  useEffect(() => {
    if (isEdited) {
      onIndexDefinitionEdit(true);
    }
  }, [isEdited, onIndexDefinitionEdit]);

  const keepDraft = useCallback(
    (draft: Omit<SearchIndexDraft, 'form'>) => {
      if (draftRef) {
        draftRef.current = { form, ...draft };
      }
    },
    [draftRef, form]
  );
  return { restored, keepDraft };
}
