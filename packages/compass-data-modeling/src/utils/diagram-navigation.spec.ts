import { expect } from 'chai';
import type { Relationship, StaticModel } from '../services/data-model-storage';
import {
  diagramField,
  followCollection,
  groupDiagramCollections,
  indexDiagramLinks,
  pageLinks,
  reconcileTrail,
  returnToStep,
} from './diagram-navigation';

function collection(ns: string): StaticModel['collections'][number] {
  return {
    ns,
    displayPosition: [0, 0],
    indexes: [],
    fieldData: { bsonType: 'object' },
  };
}

function link(from: string, to: string | null, field = 'ref'): Relationship {
  return {
    id: `${from}/${to}/${field}`,
    relationship: [
      { ns: from, fields: [field], cardinality: null },
      { ns: to, fields: ['_id'], cardinality: null },
    ],
    isInferred: false,
  };
}

describe('diagram navigation', function () {
  it('combines parallel links and preserves both directions but excludes unknown ends', function () {
    const index = indexDiagramLinks({
      collections: ['db.a', 'db.b'].map(collection),
      relationships: [
        link('db.a', 'db.b'),
        link('db.a', 'db.b', 'another'),
        link('db.b', 'db.a'),
        link('db.a', 'db.a', 'self'),
        link('db.a', 'db.missing'),
        link('db.a', null),
      ],
    });
    const a = index.collections.get('db.a');
    expect(a?.outgoing).to.deep.equal([
      {
        ns: 'db.b',
        fields: [
          { source: diagramField(['another']), target: diagramField(['_id']) },
          { source: diagramField(['ref']), target: diagramField(['_id']) },
        ],
        count: 2,
      },
    ]);
    expect(a?.incoming.map(({ ns }) => ns)).to.deep.equal(['db.b']);
    expect(a?.selfLinks).to.equal(1);
    expect(a?.count).to.equal(4);
    expect(index.sorted).to.deep.equal(['db.a', 'db.b']);
  });

  it('indexes literal dotted names and nested paths as separate fields', function () {
    const nested = link('db.a', 'db.b', 'nested');
    nested.relationship[0].fields = ['billing', 'id'];
    const index = indexDiagramLinks({
      collections: ['db.a', 'db.b'].map(collection),
      relationships: [nested, link('db.a', 'db.b', 'billing.id')],
    });
    const a = index.collections.get('db.a');
    expect(a?.fields).to.deep.equal(
      new Set(['["billing","id"]', '["billing.id"]'])
    );
    expect(
      a?.outgoing[0].fields.map(({ source }) => source?.label)
    ).to.have.members(['"billing.id"', 'billing.id']);
  });

  it('keeps the previous collection on page one and pages through distinct neighbors', function () {
    const links = Array.from({ length: 8 }, (_, i) => ({
      ns: 'db.c' + i,
      count: 1,
      fields: [],
    }));
    expect(
      pageLinks(links, 'db.c7', 0, 5).links.map(({ ns }) => ns)
    ).to.deep.equal(['db.c7', 'db.c0', 'db.c1', 'db.c2', 'db.c3']);
    expect(pageLinks(links, 'db.c7', 1, 5)).to.deep.equal({
      start: 5,
      pages: 2,
      links: links.slice(4, 7),
    });
    expect(pageLinks(links, 'db.c7', 2, 5).start).to.equal(0);
  });

  it('backs up, truncates at a selected step, removes deleted collections and bounds the trail', function () {
    const trail = Array.from({ length: 101 }, (_, i) => 'db.c' + i).reduce(
      followCollection,
      []
    );
    expect(trail).to.have.length(100);
    expect(trail[0]).to.equal('db.c1');
    expect(returnToStep(trail, trail.length - 2).at(-1)).to.equal('db.c99');
    expect(returnToStep(trail, 2)).to.deep.equal(['db.c1', 'db.c2', 'db.c3']);
    expect(reconcileTrail(trail, new Set(['db.c2', 'db.c3']))).to.deep.equal([
      'db.c2',
      'db.c3',
    ]);
  });

  for (const fixture of ['even', 'hub', 'sparse']) {
    it(`groups 380 collections with ${fixture} links regardless of input order`, function () {
      const collections = Array.from({ length: 380 }, (_, i) =>
        collection(`db.c${String(i).padStart(3, '0')}`)
      );
      const names = collections.map(({ ns }) => ns);
      let relationships: Relationship[];
      if (fixture === 'sparse') {
        relationships = [
          link(names[1], names[0]),
          link(names[2], names[0]),
          link(names[3], names[4]),
        ];
      } else {
        relationships = names.flatMap((name, i) =>
          i < 20
            ? []
            : [
                link(name, names[(i - 20) % 20]),
                ...(fixture === 'hub' && i < 362
                  ? [link(name, names[379], 'global')]
                  : []),
              ]
        );
      }

      const groups = groupDiagramCollections(
        indexDiagramLinks({ collections, relationships })
      );
      const reversed = groupDiagramCollections(
        indexDiagramLinks({
          collections: [...collections].reverse(),
          relationships: [...relationships].reverse(),
        })
      );
      expect(reversed).to.deep.equal(groups);
      const sizes = groups.map((group) => group.collections.length);
      expect(sizes.reduce((sum, size) => sum + size, 0)).to.equal(380);
      if (fixture === 'even') expect(sizes).to.deep.equal(Array(20).fill(19));
      if (fixture === 'hub')
        expect(sizes).to.deep.equal([...Array(19).fill(19), 18, 1]);
      if (fixture === 'sparse') expect(sizes).to.deep.equal([375, 3, 2]);
    });
  }
});
