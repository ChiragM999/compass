import React from 'react';

export default function RowNumberRenderer({ value }: { value: number }) {
  return <div className="table-view-cell-row-number">{value}</div>;
}
