import { expect } from 'chai';
import sinon from 'sinon';
import configureStore from '../../test/configure-store';
import { exportToLanguage } from './export-to-language';

describe('export-to-language module', function () {
  it('exports the ObjectId date used by a read-only pipeline without changing its source', async function () {
    const source = "[{ $match: { _id: ObjectId('2025-12-01') } }]";
    const { plugin, localAppRegistry } = await configureStore({
      pipelineText: source,
    });
    const exported = sinon.spy();
    localAppRegistry.on('open-aggregation-export-to-language', exported);
    try {
      await plugin.store.dispatch(exportToLanguage());
      expect(exported).to.have.been.calledOnce;
      expect(exported.firstCall.args[0]).to.match(
        /ObjectId\(['"]692cda800000000000000000['"]\)/
      );
    } finally {
      localAppRegistry.deactivate();
    }
  });

  describe('#exportToLanguage', function () {
    it('returns the export to language thunk', function () {
      expect(exportToLanguage()).to.be.a('function');
    });
  });
});
