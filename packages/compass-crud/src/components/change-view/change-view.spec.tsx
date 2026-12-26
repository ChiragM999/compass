import React from 'react';
import { BSONRegExp, Double, Int32, ObjectId } from 'bson';
import { expect } from 'chai';
import { render, screen, cleanup } from '@mongodb-js/testing-library-compass';
import { fixtureGroups } from '../../../test/before-after-fixtures';
import {
  planDocumentUpdate,
  projectConflict,
} from '../../stores/document-conflict';
import { ChangeView } from './change-view';

function renderChangeView(
  props?: Partial<React.ComponentProps<typeof ChangeView>>
) {
  return render(<ChangeView name="test" before={{}} after={{}} {...props} />);
}

describe('ChangeView Component', function () {
  afterEach(function () {
    cleanup();
  });

  it('renders', function () {
    renderChangeView({
      before: { a: 1 },
      after: { b: 2 },
    });

    expect(screen.getByTestId('change-view-test')).to.exist;
  });

  it('shows BSON type changes, including values with the same display text', function () {
    const date = new Date('2025-12-01T00:00:00.000Z');
    const id = new ObjectId('692cda800000000000000000');
    renderChangeView({
      compareBSONTypes: true,
      before: {
        date,
        id,
        regexp: new BSONRegExp('foo', 'i'),
        number: new Int32(7),
      },
      after: {
        date: date.toISOString(),
        id: id.inspect(),
        regexp: '/foo/i',
        number: new Double(7),
      },
    });
    for (const type of ['Date', 'ObjectId', 'BSONRegExp', 'Int32', 'Double']) {
      expect(screen.getByText(`(${type})`, { exact: true })).to.exist;
    }
  });

  it('labels the removed and added numeric BSON types inside arrays', function () {
    renderChangeView({
      compareBSONTypes: true,
      before: { items: [new Int32(7)] },
      after: { items: [new Double(7)] },
    });
    expect(screen.getByText('(Int32)', { exact: true })).to.exist;
    expect(screen.getByText('(Double)', { exact: true })).to.exist;
  });

  it('guards the edited array element on save and the whole array on review', function () {
    const reviewed = { name: 'first', quantity: 1 };
    const current = { items: [reviewed, { name: 'second', quantity: 1 }] };
    const edited = { items: [{ ...reviewed, quantity: 2 }] };
    const path = [
      { key: 'items', isArrayIndex: false },
      { key: '0', isArrayIndex: true },
      { key: 'quantity', isArrayIndex: false },
    ];
    const save = planDocumentUpdate({}, {}, current, [path], {});
    expect(save.readFirst).to.be.false;
    expect(save.filter).to.deep.equal({
      $and: [
        { 'items.0': { $eq: reviewed, $not: { $type: 'array' } } },
        { 'items.0.quantity': { $type: 'int' } },
      ],
    });
    const review = planDocumentUpdate({}, {}, current, [path]);
    expect(review.readFirst).to.be.false;
    expect(review.filter).to.deep.equal({
      $and: [
        {
          items: {
            $eq: current.items,
            $not: { $elemMatch: { $eq: current.items } },
          },
        },
        { 'items.0.quantity': { $type: 'int' } },
        { 'items.1.quantity': { $type: 'int' } },
      ],
    });
    expect(
      projectConflict(current, current, edited, [path]).reviewedElements
    ).to.deep.equal({
      'items[0]': reviewed,
    });
  });

  for (const group of fixtureGroups) {
    context(group.name, function () {
      for (const { name, before, after } of group.fixtures) {
        it(name, function () {
          renderChangeView({
            name,
            before,
            after,
          });

          // A bit primitive. Just trying to see if there are any errors as a
          // sort of regression test. Not sure how to write an assertion that
          // would workfor each one.
          expect(screen.getByTestId(`change-view-${name}`)).to.exist;
        });
      }
    });
  }
});
