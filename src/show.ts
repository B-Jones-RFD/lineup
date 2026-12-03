/**
 * Internal: how option and id errors quote the value they got.
 *
 * @module
 */

/** A value as errors quote it: strings in quotes, anything else as `String` gives it. */
export const show = (value: unknown): string =>
  typeof value === 'string' ? JSON.stringify(value) : String(value)
