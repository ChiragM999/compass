import { createContext } from 'react';
import type HadronDocument from '@mongodb-js/hadron-document';

export type DocumentFields = {
  fields: readonly string[];
  only: boolean;
  canPin: boolean;
  toggle(field: string): void;
  revealed?: ReadonlySet<HadronDocument>;
  setRevealed(document: HadronDocument, revealed: boolean): void;
};

export const DocumentFieldsContext = createContext<DocumentFields | null>(null);
