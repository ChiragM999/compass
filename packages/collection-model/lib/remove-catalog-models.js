'use strict';

const { remove } = require('ampersand-collection').prototype;

const BULK_REMOVAL_THRESHOLD = 256;

module.exports = function removeCatalogModels(models, options) {
  if (!Array.isArray(models) || models.length < BULK_REMOVAL_THRESHOLD) {
    return remove.call(this, models, options);
  }

  // Ampersand's set() supplies resolved models in catalog order.
  const survivors = [];
  const removedIndexes = [];
  for (const [index, model] of this.models.entries()) {
    if (model === models[removedIndexes.length]) {
      removedIndexes.push(index - removedIndexes.length);
    } else {
      survivors.push(model);
    }
  }
  if (removedIndexes.length !== models.length) {
    return remove.call(this, models, options);
  }

  // Compact in one pass while retaining the collection's array and indexes.
  for (const [index, model] of survivors.entries()) {
    this.models[index] = model;
  }
  this.models.length = survivors.length;

  const eventOptions = options ?? {};
  for (const [index, model] of models.entries()) {
    this._deIndex(model);
    try {
      if (!eventOptions.silent) {
        eventOptions.index = removedIndexes[index];
        model.trigger('remove', model, this, eventOptions);
      }
    } catch (error) {
      // The array is already compacted even if a listener aborts notification.
      for (let pending = index + 1; pending < models.length; pending++) {
        this._removeReference(models[pending], eventOptions);
      }
      throw error;
    } finally {
      this._removeReference(model, eventOptions);
    }
  }
  return models.slice();
};
