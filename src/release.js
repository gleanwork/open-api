/**
 * Readers for a node's lifecycle stage.
 *
 * `x-glean-release` is the only lifecycle annotation these readers know. The
 * older `x-glean-experimental` and `x-glean-deprecated` annotations are no
 * longer read: a node that has only those is treated as GA and not deprecated.
 *
 * `x-glean-release` has two forms:
 *
 * - Object form, on operations, properties, and parameters:
 *
 *     x-glean-release:
 *       stage: deprecated # unreleased | beta | ga | deprecated
 *       docs: https://...
 *       deprecation:
 *         message: Use newField instead
 *         introduced: 2026-10-01
 *         removal: 2027-04-15
 *
 * - List form, only for enum values, and only to deprecate them:
 *
 *     x-glean-release:
 *       - stage: deprecated
 *         enum-value: LEGACY
 *         deprecation:
 *           message: Use STANDARD instead
 *           introduced: 2026-10-01
 *           removal: 2027-04-15
 *
 * Published specs never contain `stage: unreleased` nodes, so nothing here
 * strips nodes.
 */

export const RELEASE_EXTENSION = 'x-glean-release';

const OPT_IN_STAGES = new Set(['unreleased', 'beta']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Whether a node carries `x-glean-release`, the annotation that can deprecate
 * it.
 *
 * @param {Object} node
 * @returns {boolean}
 */
export function hasDeprecationAnnotation(node) {
  return isPlainObject(node) && node[RELEASE_EXTENSION] !== undefined;
}

/**
 * The deprecation details of an `x-glean-release` entry, with the stage-level
 * `docs` filled in when the deprecation has none of its own.
 *
 * @param {Object} entry An object-form value or a list-form item
 * @returns {Object|null}
 */
function releaseDeprecation(entry) {
  if (entry.stage !== 'deprecated' || !isPlainObject(entry.deprecation)) {
    return null;
  }
  const deprecation = { ...entry.deprecation };
  if (deprecation.docs === undefined && entry.docs !== undefined) {
    deprecation.docs = entry.docs;
  }
  return deprecation;
}

/**
 * Whether calling this operation needs the SDK's opt-in flag: `stage: beta`
 * (or `unreleased`).
 *
 * @param {Object} operation The operation object
 * @returns {boolean}
 */
export function requiresOptIn(operation) {
  if (!isPlainObject(operation)) return false;

  const release = operation[RELEASE_EXTENSION];
  return isPlainObject(release) && OPT_IN_STAGES.has(release.stage);
}

/**
 * The deprecation the node sets on itself, or null when it sets none.
 *
 * Reads the object form of `x-glean-release` with `stage: deprecated`.
 *
 * @param {Object} node An operation, parameter, or schema
 * @returns {Object|null} `{ message, introduced, removal, docs }`, each optional
 */
export function getDeprecation(node) {
  if (!isPlainObject(node)) return null;

  const release = node[RELEASE_EXTENSION];
  return isPlainObject(release) ? releaseDeprecation(release) : null;
}

/**
 * The enum values the node deprecates.
 *
 * Reads the list form of `x-glean-release`. `enum-value` can sit on the list
 * item or inside its `deprecation`.
 *
 * @param {Object} node A schema
 * @returns {Array<{ enumValue: string, deprecation: Object }>}
 */
export function getEnumValueDeprecations(node) {
  if (!isPlainObject(node)) return [];

  const release = node[RELEASE_EXTENSION];
  if (!Array.isArray(release)) return [];
  return release.flatMap((item) => {
    if (!isPlainObject(item)) return [];
    const deprecation = releaseDeprecation(item);
    const enumValue = item['enum-value'] ?? deprecation?.['enum-value'];
    if (!deprecation || typeof enumValue !== 'string') return [];
    return [{ enumValue, deprecation }];
  });
}
