import { FileUserData, z } from '@mongodb-js/compass-user-data';
import { createLogger } from '@mongodb-js/compass-logging';
import toNS from '@mongodb-js/mongodb-ns';
import type {
  CollectionLinkChoice,
  CollectionLinkSource,
} from '@mongodb-js/compass-components';
import type { MongoDBDataModelDescription } from './data-model-storage';

const { log, mongoLogId } = createLogger('COMPASS-COLLECTION-LINKS');
const rememberedId = 'remembered-choices';
const rememberedName = rememberedId + '.json';

const linkFile = z.object({
  version: z.literal(1),
  databases: z.array(z.string().min(1)).optional(),
  links: z.array(
    z.object({
      from: z.string().min(1),
      field: z.string().min(1),
      to: z.array(z.string().min(1)).min(1),
      toField: z.string().min(1).default('_id'),
      guess: z.boolean().default(false),
    })
  ),
});

const choiceFile = z.object({
  version: z.literal(1),
  choices: z.array(
    z.object({
      from: z.string().min(1),
      field: z.string().min(1),
      to: z.string().min(1),
    })
  ),
});

function onReadError(filename: string) {
  log.warn(
    mongoLogId(1_001_000_468),
    'Filesystem',
    'Skipped collection links file',
    { filename }
  );
}

export function createCollectionLinkFileStorage(basePath?: string) {
  const files = new FileUserData(linkFile, 'CollectionLinks', {
    basePath,
    includeFile: (filename) => filename !== rememberedName,
    onReadError,
  });
  let choicesDamaged = false;
  const choices = new FileUserData(choiceFile, 'CollectionLinks', {
    basePath,
    includeFile: (filename) => filename === rememberedName,
    onReadError: (filename) => {
      choicesDamaged = true;
      onReadError(filename);
    },
  });

  return {
    async readFiles(): Promise<CollectionLinkSource[]> {
      const { data } = await files.readAll();
      return data.flatMap(({ links, databases }) =>
        links.flatMap(({ to, ...link }) =>
          to.map((target) => ({ ...link, to: target, databases }))
        )
      );
    },
    async readChoices(): Promise<CollectionLinkChoice[]> {
      const { data } = await choices.readAll();
      return data[0]?.choices ?? [];
    },
    async writeChoices(choicesToSave: CollectionLinkChoice[]) {
      // Saving would replace choices that could not be read
      choicesDamaged = false;
      await choices.readAll();
      if (choicesDamaged) return false;
      return choices.write(rememberedId, {
        version: 1,
        choices: choicesToSave,
      });
    },
  };
}

export async function getDiagramCollectionLinks(
  diagrams: MongoDBDataModelDescription[]
): Promise<CollectionLinkSource[]> {
  const { selectCurrentModel } = await import('../store/diagram.js');
  return diagrams.flatMap(({ edits }) => {
    try {
      return selectCurrentModel(edits).relationships.flatMap(
        ({ relationship: [left, right] }) => {
          const leftField = left.fields?.join('.');
          const rightField = right.fields?.join('.');
          if (!left.ns || !right.ns || !leftField || !rightField) return [];
          const leftNS = toNS(left.ns);
          const rightNS = toNS(right.ns);
          if (
            !leftNS.collection ||
            !rightNS.collection ||
            leftNS.database !== rightNS.database
          )
            return [];
          if (
            leftField === '_id' &&
            (rightField !== '_id' ||
              (left.cardinality === 1 && (right.cardinality ?? 0) > 1))
          ) {
            return [
              {
                from: rightNS.collection,
                field: rightField,
                to: leftNS.collection,
                toField: '_id',
                guess: false,
                databases: [leftNS.database],
              },
            ];
          }
          if (
            rightField === '_id' &&
            (leftField !== '_id' ||
              (right.cardinality === 1 && (left.cardinality ?? 0) > 1))
          ) {
            return [
              {
                from: leftNS.collection,
                field: leftField,
                to: rightNS.collection,
                toField: '_id',
                guess: false,
                databases: [rightNS.database],
              },
            ];
          }
          return [];
        }
      );
    } catch {
      return [];
    }
  });
}
