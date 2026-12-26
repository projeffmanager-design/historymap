// Versioned habitat defaults; MongoDB overrides and deletion tombstones take priority.
'use strict';
const catalog = require('./duckHabitatsData.json');
const byId = new Map(catalog.map(row => [row._id, row]));
function getBuiltinDuckHabitat(id) { return byId.get(String(id)); }
function mergeDuckHabitats(rows, type) {
  const types = type ? new Set(type.split(',').map(t => t.trim())) : null;
  const merged = new Map(catalog.map(row => [row._id, row]));
  for (const row of rows) merged.set(String(row._id), row);
  return [...merged.values()].filter(row => !row.catalog_deleted && (!types || types.has(row.resource_type)));
}
function duckHabitatUpdate(id, doc) {
  const defaults = { ...getBuiltinDuckHabitat(id) };
  delete defaults._id;
  const changes = { ...doc, catalog_deleted: false };
  // MongoDB cannot $set and $setOnInsert the same path.
  for (const key of Object.keys(changes)) delete defaults[key];
  return { $set: changes, $setOnInsert: defaults };
}
module.exports = { catalog, getBuiltinDuckHabitat, mergeDuckHabitats, duckHabitatUpdate };
