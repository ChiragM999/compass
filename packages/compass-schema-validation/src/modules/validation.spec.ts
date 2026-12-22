import { expect } from 'chai';
import { Binary, UUID } from 'bson';
import toNS from '@mongodb-js/mongodb-ns';
import sinon from 'sinon';
import { createDefaultConnectionInfo } from '@mongodb-js/testing-library-compass';
import { createNoopTrack } from '@mongodb-js/compass-telemetry/provider';
import { toJSString } from '@mongodb-js/shell-bson-parser';
import { configureStore } from '../stores/store';

import { enableEditRules } from './edit-mode';
import reducer, {
  checkValidator,
  validationActionChanged,
  validationLevelChanged,
  validatorChanged,
  validationFetched,
  fetchValidation,
  saveValidation,
  validationSaveFailed,
} from './validation';

const services = {} as Parameters<typeof configureStore>[1];
const createStore = () => configureStore({}, services);

describe('validation module', function () {
  describe('#checkValidator', function () {
    it('returns parsed JS validation query and error information', async function () {
      expect(
        await checkValidator("{ $jsonSchema: { bsonType: 'object' } }")
      ).to.deep.equal({
        syntaxError: null,
        validator: { $jsonSchema: { bsonType: 'object' } },
      });
    });

    it('returns a syntax error for invalid input', async function () {
      const { syntaxError } = await checkValidator('{ $jsonSchema: ');
      expect(syntaxError).to.not.equal(null);
    });
  });

  describe('#saveValidation', function () {
    for (const [title, validation] of [
      ['without validation', undefined],
      ['with only a level', { validationLevel: 'strict' }],
    ] as const) {
      it(`applies the first rules of a collection ${title}`, async function () {
        const updateCollection = sinon.stub().resolves({});
        const store = configureStore(
          { namespace: toNS('shop.orders') },
          {
            ...services,
            track: createNoopTrack(),
            connectionInfoRef: {
              current: { ...createDefaultConnectionInfo(), title: 'shop' },
            },
            dataService: {
              aggregate: sinon.stub(),
              sampleCursor: sinon.stub(),
              isCancelError: (error): error is Error => error === undefined,
              collectionInfo: sinon.stub().resolves({ validation }),
              updateCollection,
            },
          }
        );
        await store.dispatch(fetchValidation(store.getState().namespace));
        store.dispatch(enableEditRules());
        await store.dispatch(
          saveValidation({
            validator: '{ total: { $exists: true } }',
            validationAction: 'error',
            validationLevel: 'strict',
          })
        );
        expect(store.getState().validation.error).to.equal(null);
        expect(updateCollection).to.have.been.calledOnceWith('shop.orders', {
          validator: { total: { $exists: true } },
          validationAction: 'error',
          validationLevel: 'strict',
        });
      });
    }
  });

  describe('#reducer', function () {
    context(
      'when the action is not presented in validation module',
      function () {
        it('returns the default state', function () {
          expect(reducer(undefined, { type: 'test' } as any)).to.deep.equal({
            validator: '',
            validationAction: 'error',
            validationLevel: 'strict',
            isChanged: false,
            isSaving: false,
            syntaxError: null,
            error: null,
          });
        });
      }
    );

    context('when the action is validationActionChanged', function () {
      it('returns the new state', function () {
        const validation = reducer(undefined, validationActionChanged('warn'));

        expect(validation.validationAction).to.equal('warn');
        expect(validation.isChanged).to.equal(true);
      });
    });

    context('when the action is validationLevelChanged', function () {
      it('returns the new state', function () {
        const validation = reducer(
          undefined,
          validationLevelChanged('moderate')
        );

        expect(validation.validationLevel).to.equal('moderate');
        expect(validation.isChanged).to.equal(true);
      });
    });

    context('when the action is validatorChanged', function () {
      it('returns the new state for the simple object', async function () {
        const store = createStore();
        await store.dispatch(
          validatorChanged(`{
          $jsonSchema: { bsonType: 'object', required: [ 'name' ] }
        }`)
        );

        expect(store.getState().validation.validator).to.equal(`{
          $jsonSchema: { bsonType: 'object', required: [ 'name' ] }
        }`);
      });

      it('returns the new state for the object with regex', async function () {
        const store = createStore();
        await store.dispatch(
          validatorChanged(`{
          'name': 'test',
          'options': {
            'validator': {
              'number': {
                '$exists': true
              },
              'last_name': {
                '$regex': '^foo'
              }
            },
            'validationLevel': 'strict',
            'validationAction': 'error'
          }
        }`)
        );

        expect(store.getState().validation.validator).to.equal(`{
          'name': 'test',
          'options': {
            'validator': {
              'number': {
                '$exists': true
              },
              'last_name': {
                '$regex': '^foo'
              }
            },
            'validationLevel': 'strict',
            'validationAction': 'error'
          }
        }`);
      });
    });

    context('when the action is validationFetched', function () {
      it('returns the new state', function () {
        const validation = reducer(
          undefined,
          validationFetched({
            validator: { name: { $exists: true } },
            validationAction: 'warn',
            validationLevel: 'off',
          })
        );
        const validator = toJSString({ name: { $exists: true } }, 2);

        expect(validation).to.deep.equal({
          isChanged: false,
          isSaving: false,
          prevValidation: {
            validator,
            validationAction: 'warn',
            validationLevel: 'off',
          },
          validator,
          validationAction: 'warn',
          validationLevel: 'off',
          syntaxError: null,
          error: null,
        });
      });

      it('preserves BSON types so that the validator stays queryable (COMPASS-4989)', async function () {
        const keyId = new UUID(
          '48b481f0-31c7-4b2d-81d4-987ac69262a9'
        ).toBinary();
        const encrypt = {
          encrypt: {
            keyId: [keyId],
            algorithm: 'AEAD_AES_256_CBC_HMAC_SHA_512-Deterministic',
          },
        };
        const validation = reducer(
          undefined,
          validationFetched({
            validator: {
              $jsonSchema: {
                bsonType: 'object',
                properties: {
                  some_item_needing_encryption: encrypt,
                  anArrayNeedingEncyrptionInside: {
                    bsonType: 'array',
                    items: {
                      bsonType: 'object',
                      properties: { encryptId: encrypt },
                    },
                  },
                },
              },
            },
            validationAction: 'error',
            validationLevel: 'strict',
          })
        );

        expect(validation.validator).to.include(
          "UUID('48b481f0-31c7-4b2d-81d4-987ac69262a9')"
        );
        expect(validation.validator).to.not.include('$binary');

        const { syntaxError, validator } = await checkValidator(
          validation.validator
        );
        expect(syntaxError).to.equal(null);

        const properties = (validator as any).$jsonSchema.properties;
        for (const parsedKeyId of [
          properties.some_item_needing_encryption.encrypt.keyId[0],
          properties.anArrayNeedingEncyrptionInside.items.properties.encryptId
            .encrypt.keyId[0],
        ]) {
          expect(parsedKeyId).to.be.instanceOf(Binary);
          expect(parsedKeyId.sub_type).to.equal(Binary.SUBTYPE_UUID);
          expect(parsedKeyId.toString('base64')).to.equal(
            keyId.toString('base64')
          );
        }
      });
    });

    context('when the action is validationSaveFailed', function () {
      it('returns the new state', function () {
        const validation = reducer(
          undefined,
          validationSaveFailed({
            message: 'Validation save failed!',
          })
        );

        expect(validation).to.deep.equal({
          validator: '',
          validationAction: 'error',
          validationLevel: 'strict',
          isChanged: false,
          isSaving: false,
          syntaxError: null,
          error: {
            message: 'Validation save failed!',
          },
        });
      });
    });
  });
});
