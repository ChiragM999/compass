import toNS from '@mongodb-js/mongodb-ns';
import type {
  DataModelCollection,
  FieldPath,
  Relationship,
  StaticModel,
} from '../services/data-model-storage';
import { serializeFieldPath } from './utils';

export const LARGE_DIAGRAM_LIMIT = 60;
const TRAIL_LIMIT = 100;

export const DIAGRAM_VIEWS = ['Follow links', 'Overview', 'Full map'] as const;
export type DiagramView = (typeof DIAGRAM_VIEWS)[number];

export function diagramField(path: FieldPath) {
  return {
    id: serializeFieldPath(path),
    label: path
      .map((segment) =>
        /[."\\]/.test(segment) ? JSON.stringify(segment) : segment
      )
      .join('.'),
  };
}

export type DiagramField = ReturnType<typeof diagramField>;

export type LinkedCollection = {
  ns: string;
  fields: { source?: DiagramField; target?: DiagramField }[];
  count: number;
};

export type CollectionLinks = {
  collection: DataModelCollection;
  name: string;
  outgoing: LinkedCollection[];
  incoming: LinkedCollection[];
  fields: Set<string>;
  selfLinks: number;
  count: number;
};

export function indexDiagramLinks(model: StaticModel) {
  const collections = new Map<string, CollectionLinks>(
    model.collections.map((collection) => [
      collection.ns,
      {
        collection,
        name: toNS(collection.ns).collection,
        outgoing: [],
        incoming: [],
        fields: new Set<string>(),
        selfLinks: 0,
        count: 0,
      },
    ])
  );
  const relationshipsByNamespace = new Map<string, Relationship[]>();
  const outgoing = new Map<string, Map<string, LinkedCollection>>();
  const incoming = new Map<string, Map<string, LinkedCollection>>();

  function addLink(
    index: typeof outgoing,
    from: string,
    to: string,
    fields: LinkedCollection['fields'][number]
  ) {
    let neighbors = index.get(from);
    if (!neighbors) {
      neighbors = new Map();
      index.set(from, neighbors);
    }
    let link = neighbors.get(to);
    if (!link) {
      link = { ns: to, fields: [], count: 0 };
      neighbors.set(to, link);
    }
    link.count++;
    link.fields.push(fields);
  }

  for (const relationship of model.relationships) {
    const [from, to] = relationship.relationship;
    for (const ns of new Set([from.ns, to.ns])) {
      if (!ns) continue;
      const relationships = relationshipsByNamespace.get(ns);
      if (relationships) relationships.push(relationship);
      else relationshipsByNamespace.set(ns, [relationship]);
    }
    if (!from.ns || !to.ns) continue;
    const source = collections.get(from.ns);
    const target = collections.get(to.ns);
    if (!source || !target) continue;
    source.count++;
    const fromField = from.fields?.length
      ? diagramField(from.fields)
      : undefined;
    const toField = to.fields?.length ? diagramField(to.fields) : undefined;
    if (fromField) source.fields.add(fromField.id);
    if (toField) target.fields.add(toField.id);
    if (source === target) {
      source.selfLinks++;
      continue;
    }
    target.count++;
    const fields = { source: fromField, target: toField };
    addLink(outgoing, from.ns, to.ns, fields);
    addLink(incoming, to.ns, from.ns, fields);
  }

  const byName = (a: string, b: string) => {
    const first = collections.get(a)?.name ?? a;
    const second = collections.get(b)?.name ?? b;
    return first.localeCompare(second) || (a < b ? -1 : Number(a > b));
  };
  const byCount = (a: string, b: string) =>
    (collections.get(b)?.count ?? 0) - (collections.get(a)?.count ?? 0) ||
    byName(a, b);
  const sorted = [...collections.keys()].sort(byCount);
  for (const [ns, item] of collections) {
    for (const [index, side] of [
      [outgoing, 'outgoing'],
      [incoming, 'incoming'],
    ] satisfies [typeof outgoing, 'outgoing' | 'incoming'][]) {
      item[side] = [...(index.get(ns)?.values() ?? [])].sort((a, b) =>
        byCount(a.ns, b.ns)
      );
      for (const link of item[side]) {
        link.fields.sort(
          (a, b) =>
            (a.source?.id ?? '').localeCompare(b.source?.id ?? '') ||
            (a.target?.id ?? '').localeCompare(b.target?.id ?? '')
        );
      }
    }
  }
  return { collections, sorted, relationshipsByNamespace, byName };
}

export type DiagramLinkIndex = ReturnType<typeof indexDiagramLinks>;

type DiagramGroup = {
  id: string;
  name: string;
  collections: string[];
  linkedGroups: Set<string>;
};

export function groupDiagramCollections(index: DiagramLinkIndex) {
  const { collections, sorted, byName } = index;
  const maxMain = Math.min(40, Math.ceil(collections.size / 16));
  const main = [...collections.values()]
    .filter((item) => item.incoming.length >= 2)
    .sort(
      (a, b) =>
        b.incoming.length - a.incoming.length ||
        byName(a.collection.ns, b.collection.ns)
    )
    .slice(0, maxMain);
  const groups = new Map<string, DiagramGroup>();
  const membership = new Map<string, string>();
  for (const { collection, name } of main) {
    const id = 'collection:' + collection.ns;
    groups.set(id, { id, name, collections: [], linkedGroups: new Set() });
    membership.set(collection.ns, id);
  }

  const neighbors = new Map<string, string[]>();
  for (const [ns, item] of collections) {
    const weights = new Map<string, number>();
    for (const link of [...item.outgoing, ...item.incoming]) {
      weights.set(link.ns, (weights.get(link.ns) ?? 0) + link.count);
    }
    neighbors.set(
      ns,
      [...weights.keys()].sort(
        (a, b) =>
          (weights.get(b) ?? 0) - (weights.get(a) ?? 0) ||
          (collections.get(a)?.count ?? 0) - (collections.get(b)?.count ?? 0) ||
          byName(a, b)
      )
    );
  }

  // Each breadth-first step uses the same set of assigned neighbors.
  let frontier = [...membership.keys()];
  while (frontier.length) {
    const candidates = new Set<string>();
    for (const ns of frontier) {
      for (const neighbor of neighbors.get(ns) ?? []) {
        if (!membership.has(neighbor)) candidates.add(neighbor);
      }
    }
    const next = new Map<string, string>();
    for (const ns of candidates) {
      for (const neighbor of neighbors.get(ns) ?? []) {
        const group = membership.get(neighbor);
        if (group) {
          next.set(ns, group);
          break;
        }
      }
    }
    frontier = [...next.keys()];
    for (const [ns, group] of next) membership.set(ns, group);
  }

  for (const ns of sorted) {
    const linked = !!collections.get(ns)?.count;
    const id = membership.get(ns) ?? (linked ? 'other' : 'no-links');
    let group = groups.get(id);
    if (!group) {
      group = {
        id,
        name: linked ? 'Other' : 'No links',
        collections: [],
        linkedGroups: new Set(),
      };
      groups.set(id, group);
    }
    group.collections.push(ns);
    membership.set(ns, id);
  }

  for (const ns of sorted) {
    const item = collections.get(ns);
    const from = groups.get(membership.get(ns) ?? '');
    if (!item || !from) continue;
    for (const link of item.outgoing) {
      const to = groups.get(membership.get(link.ns) ?? '');
      if (to && from !== to) {
        from.linkedGroups.add(to.id);
        to.linkedGroups.add(from.id);
      }
    }
  }

  return [...groups.values()].sort(
    (a, b) =>
      b.collections.length - a.collections.length ||
      a.name.localeCompare(b.name) ||
      byName(a.id, b.id)
  );
}

export function followCollection(trail: string[], ns: string) {
  return trail[trail.length - 1] === ns
    ? trail
    : [...trail.slice(1 - TRAIL_LIMIT), ns];
}

export function returnToStep(trail: string[], step: number) {
  return step < 0 ? trail : trail.slice(0, step + 1);
}

export function reconcileTrail(trail: string[], existing: ReadonlySet<string>) {
  return trail.filter((ns) => existing.has(ns));
}

export function pageLinks<T extends { ns: string }>(
  links: T[],
  previous: string | undefined,
  page: number,
  pageSize: number
) {
  const previousIndex = links.findIndex((link) => link.ns === previous);
  const ordered =
    previousIndex > 0
      ? [
          links[previousIndex],
          ...links.slice(0, previousIndex),
          ...links.slice(previousIndex + 1),
        ]
      : links;
  const pages = Math.max(1, Math.ceil(links.length / pageSize));
  const start = (page % pages) * pageSize;
  return { start, pages, links: ordered.slice(start, start + pageSize) };
}
