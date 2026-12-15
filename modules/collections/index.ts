// Module barrel: app routes/pages consume collections through here (never
// via ./repository directly — see eslint app/** layering). Mirrors the
// bounties/threads/ai-search barrel pattern.
export {
  MAX_COLLECTION_METADATA_BYTES,
  createCollection,
  getUserCollections,
  getUserCollectionsLight,
  getCollection,
  addToCollection,
  addManyToCollection,
  removeFromCollection,
  deleteCollection,
  findSavedCollectionIds,
} from './repository';
