import { isPlainObject, isEqualWith } from 'lodash';
import { bsonEqual } from './bson-equal';

/**
 * Determines if a field in the query has a distinct value (equality or $in).
 *
 * @param  {Any}  field   the right-hand side of a document field
 * @param  {Any}  value   the value to check
 * @return {Boolean}      whether or not value is included in field
 */
export const hasDistinctValue = (field: unknown, value?: unknown) => {
  // field not present, add primitive value
  if (field === undefined) {
    return false;
  }
  // field is object, could be a $in clause or a primitive value
  if (
    field &&
    typeof field === 'object' &&
    '$in' in field &&
    isPlainObject(field)
  ) {
    const values: unknown = field.$in;
    if (Array.isArray(values)) {
      return values.some((other: unknown) =>
        isEqualWith(value, other, bsonEqual)
      );
    }
  }
  // it is not a $in operator, check value directly
  return isEqualWith(field, value, bsonEqual);
};
