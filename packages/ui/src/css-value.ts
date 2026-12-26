/**
 * Returns a value for use in one CSS declaration, throwing when it could add others or load a URL
 *
 * React's server renderer escapes style values as HTML but not as CSS, so a ";" would end the
 * declaration. A backslash can spell any of the other refused parts.
 */
export function cssValue<Value>(name: string, value: Value): Value {
  if (typeof value !== 'number' && /[;{}\\]|\/\*|url\(/i.test(String(value))) {
    throw new Error(
      `${name} cannot be "${String(value)}": a style value may not contain ";", "{", "}", "\\", "/*" or "url("`,
    )
  }
  return value
}
