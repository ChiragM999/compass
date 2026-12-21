import React from 'react';
import { Icon } from '@mongodb-js/compass-components';
import type { TableHeaderType } from '../../stores/grid-store';

const BEM_BASE = 'ag-header-breadcrumb';
const ICON_TYPE: Partial<Record<TableHeaderType, string>> = {
  Array: '[ ]',
  Object: '{ }',
};

type BreadcrumbComponentProps = {
  collection: string;
  pathChanged: (path: (string | number)[], types: TableHeaderType[]) => void;
  path: (string | number)[];
  types: TableHeaderType[];
};

export default function BreadcrumbComponent({
  collection,
  pathChanged,
  path,
  types,
}: BreadcrumbComponentProps) {
  return (
    <div className={`${BEM_BASE}-container`}>
      <button
        type="button"
        onClick={() => pathChanged([], [])}
        className={`${BEM_BASE}-tab`}
      >
        <Icon glyph="Home" size="xsmall" className={`${BEM_BASE}-home-icon`} />
        {collection}
      </button>
      {path.map((name, i) => {
        const active = i === path.length - 1;
        const label =
          typeof name === 'number' && i > 0
            ? `${path[i - 1]}.${name}`
            : String(name);
        return (
          <button
            type="button"
            key={i}
            onClick={() =>
              pathChanged(path.slice(0, i + 1), types.slice(0, i + 1))
            }
            aria-current={active ? 'location' : undefined}
            className={
              active
                ? `${BEM_BASE}-tab ${BEM_BASE}-tab-active`
                : `${BEM_BASE}-tab`
            }
          >
            {label} {ICON_TYPE[types[i]]}
          </button>
        );
      })}
    </div>
  );
}
