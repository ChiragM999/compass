import React, { useState } from 'react';
import type { Document } from 'mongodb';
import {
  FormFieldContainer,
  Label,
  Banner,
  Description,
  TextArea,
  css,
  fontFamilies,
  spacing,
} from '@mongodb-js/compass-components';
import {
  encryptedFieldConfigToText,
  textToUnparsedEncryptedFieldConfig,
} from '../../../utils/csfle-handler';

const errorContainerStyles = css({
  padding: spacing[400],
  width: '100%',
});

const editorStyles = css({
  '& textarea': {
    fontFamily: fontFamilies.code,
    whiteSpace: 'pre',
    resize: 'vertical',
  },
});

const ENCRYPTED_FIELDS_MAP_PLACEHOLDER = {
  '$compass.rawText': `{
/**
 * // Client-side encrypted fields map configuration:
 * 'database.collection': {
 *   fields: [
 *     {
 *       keyId: UUID("..."),
 *       path: '...',
 *       bsonType: '...',
 *       queries: [{ queryType: 'equality' }]
 *     }
 *   ]
 * }
 */
}
`,
};

const encryptedFieldsMapEditorId = 'encrypted-fields-map-editor-id';
const encryptedFieldsMapLabelId = 'encrypted-fields-map-label-id';

function EncryptedFieldConfigInput({
  encryptedFieldsMap,
  errorMessage,
  label,
  description,
  onChange,
}: {
  encryptedFieldsMap: Document | undefined;
  errorMessage: string | undefined;
  onChange: (value: Document | undefined) => void;
  label: React.ReactNode;
  description: React.ReactNode;
}): React.ReactElement {
  const [encryptedFieldsMapText, setEncryptedFieldsMapText] = useState(() => {
    return encryptedFieldConfigToText(
      encryptedFieldsMap ?? ENCRYPTED_FIELDS_MAP_PLACEHOLDER
    );
  });

  return (
    <div data-testid="connection-csfle-encrypted-fields-map">
      <FormFieldContainer>
        <Label
          id={encryptedFieldsMapLabelId}
          htmlFor={encryptedFieldsMapEditorId}
        >
          {label}
        </Label>
        <Description>{description}</Description>
        <TextArea
          data-testid="encrypted-fields-map-editor"
          id={encryptedFieldsMapEditorId}
          aria-labelledby={encryptedFieldsMapLabelId}
          className={editorStyles}
          rows={16}
          spellCheck={false}
          value={encryptedFieldsMapText}
          onChange={({ target: { value: newText } }) => {
            setEncryptedFieldsMapText(newText);
            // Parsing is async, so the form gets the raw text straight away and
            // parses it when saving or connecting
            onChange(textToUnparsedEncryptedFieldConfig(newText));
          }}
        />
      </FormFieldContainer>
      {errorMessage && (
        <div className={errorContainerStyles}>
          <Banner variant="danger">{errorMessage}</Banner>
        </div>
      )}
    </div>
  );
}

export default EncryptedFieldConfigInput;
