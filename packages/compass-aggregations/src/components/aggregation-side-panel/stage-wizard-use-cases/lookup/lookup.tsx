import {
  Body,
  spacing,
  css,
  TextInput,
  Combobox,
  ComboboxWithCustomOption,
  ComboboxOption,
  isLinkQueryPath,
  useCollectionLinkCatalog,
  useCollectionLinkService,
  type CollectionLinkCatalog,
} from '@mongodb-js/compass-components';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { connect } from 'react-redux';
import toNS from '@mongodb-js/mongodb-ns';
import type { RootState } from '../../../../modules';
import { fetchCollectionFields } from '../../../../modules/collections-fields';
import type { CollectionData } from '../../../../modules/collections-fields';
import type { WizardComponentProps } from '..';
import { FieldCombobox } from '../field-combobox';

const LOOKUP_TITLE = 'Join documents from';

type LookupFormState = {
  from: string;
  localField: string;
  foreignField: string;
  as: string;
};

const containerStyles = css({
  display: 'flex',
  flexDirection: 'column',
  gap: spacing[200],
});

const titleStyles = css({
  minWidth: `${LOOKUP_TITLE.length}ch`,
  textAlign: 'right',
});

const formGroup = css({
  display: 'flex',
  gap: spacing[200],
  alignItems: 'center',
});

const inputFieldStyles = css({
  width: '300px',
});

type LinkedFields = { localField?: string; foreignField?: string };

/** The one link between two collections, whichever of them has the field */
function findLinkedFields(
  catalog: CollectionLinkCatalog,
  namespace: string,
  from: string,
  collections: Record<string, CollectionData>
): LinkedFields {
  const { database, collection } = toNS(namespace);
  const linksTo = (source: string, target: string) =>
    catalog
      .outgoing(database, source, ({ to }) => Object.hasOwn(collections, to))
      .filter(({ to, field }) => to === target && isLinkQueryPath(field));

  const outgoing = linksTo(collection, from);
  if (outgoing.length > 1) return {};
  if (outgoing.length === 1) {
    return {
      localField: outgoing[0].field,
      foreignField: outgoing[0].toField,
    };
  }
  const incoming = linksTo(from, collection);
  return incoming.length === 1
    ? { localField: incoming[0].toField, foreignField: incoming[0].field }
    : {};
}

type LookupOwnProps = WizardComponentProps & { namespace?: string };
type MappedProps = {
  collectionsFields: Record<string, CollectionData>;
  onSelectCollection: (collection: string) => void;
};
type LookupProps = LookupOwnProps & MappedProps;

export const LookupForm = ({
  fields,
  collectionsFields,
  onSelectCollection,
  onChange,
  namespace,
}: LookupProps) => {
  const [formData, setFormData] = useState<LookupFormState>({
    as: '',
    from: '',
    foreignField: '',
    localField: '',
  });

  // What the links filled in, so that another collection can replace it
  const [suggested, setSuggested] = useState<LinkedFields>({});
  const catalog = useCollectionLinkCatalog();
  const linkService = useCollectionLinkService();
  useEffect(() => {
    void linkService?.load().catch(() => undefined);
  }, [linkService]);

  const onSelectOption = useCallback(
    (option: keyof LookupFormState, value: string | null) => {
      if (value === null) {
        return;
      }

      // We set the "as" form field if:
      // 1. The value was not set initially and
      // 2. The value was set initially programmatically and
      //  was not changed by the user or the value is empty
      const newData: LookupFormState = { ...formData, [option]: value };
      if (option === 'from') {
        if (!formData.as || formData.from === formData.as) {
          newData.as = value;
        }
        const linked =
          catalog && namespace && Object.hasOwn(collectionsFields, value)
            ? findLinkedFields(catalog, namespace, value, collectionsFields)
            : {};
        const filled: LinkedFields = {};
        for (const name of ['localField', 'foreignField'] as const) {
          if (!formData[name] || formData[name] === suggested[name]) {
            newData[name] = linked[name] ?? '';
            filled[name] = linked[name];
          }
        }
        setSuggested(filled);
      } else if (value !== formData[option]) {
        // The combobox also reports an unchanged value, when it loses the focus
        setSuggested({ ...suggested, [option]: undefined });
      }

      // Call onChange with the new value and an error if any of the fields is empty
      const anyEmptyValue = Object.values(newData).some((x) => !x);
      onChange(
        JSON.stringify(newData),
        anyEmptyValue ? new Error('Enter all the fields') : null
      );

      // Fetch the fields of the selected collection if it was changed
      if (option === 'from' && newData.from !== formData.from) {
        onSelectCollection(newData.from);
      }

      setFormData(newData);
    },
    [
      catalog,
      collectionsFields,
      formData,
      namespace,
      onChange,
      onSelectCollection,
      suggested,
    ]
  );

  const collectionInfo = useMemo(
    () => (formData.from ? collectionsFields[formData.from] : null),
    [formData.from, collectionsFields]
  );

  const localFields =
    formData.localField &&
    !fields.some(({ name }) => name === formData.localField)
      ? [...fields, { name: formData.localField, type: undefined }]
      : fields;
  const foreignFields = collectionInfo?.fields ?? [];
  const foreignOptions =
    formData.foreignField && !foreignFields.includes(formData.foreignField)
      ? [...foreignFields, formData.foreignField]
      : foreignFields;

  return (
    <div className={containerStyles}>
      <div className={formGroup}>
        <Body className={titleStyles}>{LOOKUP_TITLE}</Body>
        <Combobox
          aria-label="Select collection"
          placeholder="Select collection"
          value={formData.from}
          clearable={false}
          className={inputFieldStyles}
          onChange={(value: string | null) => onSelectOption('from', value)}
        >
          {Object.keys(collectionsFields).map((coll, index) => (
            <ComboboxOption key={index} value={coll} />
          ))}
        </Combobox>
      </div>
      <div className={formGroup}>
        <Body className={titleStyles}>where</Body>
        <ComboboxWithCustomOption
          className={inputFieldStyles}
          aria-label="Select foreign field"
          value={formData.foreignField || null}
          inputValue={formData.foreignField}
          placeholder="Select foreign field"
          size="default"
          clearable={false}
          onChange={(value: string | null) =>
            onSelectOption('foreignField', value)
          }
          searchState={(() => {
            if (collectionInfo?.isLoading) {
              return 'loading';
            }
            if (collectionInfo?.error) {
              return 'error';
            }
            return 'unset';
          })()}
          searchLoadingMessage="Fetching fields ..."
          searchErrorMessage={
            'Failed to fetch the fields. Type the field name manually.'
          }
          searchEmptyMessage={
            !formData.from ? 'Select a collection first.' : undefined
          }
          options={foreignOptions.map((value) => ({ value }))}
          renderOption={(option, index) => {
            return (
              <ComboboxOption
                key={index}
                value={option.value}
                displayName={option.value}
              />
            );
          }}
        />
      </div>
      <div className={formGroup}>
        <Body className={titleStyles}>matches</Body>
        <FieldCombobox
          className={inputFieldStyles}
          aria-label="Select local field"
          value={formData.localField || null}
          inputValue={formData.localField}
          placeholder="Select local field"
          clearable={false}
          onChange={(value: string | null) =>
            onSelectOption('localField', value)
          }
          fields={localFields}
        />
      </div>
      <div className={formGroup}>
        <Body
          aria-label="Name of the array"
          id="lookup-stage-as-input-label"
          className={titleStyles}
        >
          as
        </Body>
        <div className={inputFieldStyles}>
          <TextInput
            value={formData.as}
            title="Name of the array"
            aria-labelledby="lookup-stage-as-input-label"
            data-testid="name-of-the-array-input"
            placeholder="Name of the array"
            onChange={(e) => onSelectOption('as', e.target.value)}
          />
        </div>
      </div>
    </div>
  );
};

export default connect(
  (state: RootState) => ({
    namespace: state.namespace,
    collectionsFields: state.collectionsFields,
  }),
  {
    onSelectCollection: fetchCollectionFields,
  }
)(LookupForm);
