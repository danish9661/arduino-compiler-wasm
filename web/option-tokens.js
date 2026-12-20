// Board-option planInputs mix compiler flags with linker inputs. Only the
// compile-safe flags may be appended to clang argv: object/archive paths are
// additional inputs, and in `.c` mode `-x c` makes clang treat them as extra
// source files. Link inputs already come from the immutable core pack plan.

const OBJECT_OR_ARCHIVE = /^(?!-)(?:[^\s]*\/)?[^/\s]+\.(?:o|a)$/i;

export function isCompileOptionInput(input) {
  const kind = String(input?.kind ?? '');
  if (kind === 'directObjects' || kind.startsWith('artifacts.')) return false;
  const token = String(input?.token ?? '').trim();
  if (!token) return false;
  return !OBJECT_OR_ARCHIVE.test(token);
}

export function splitOptionInputs(planInputs = []) {
  const compile = [];
  const link = [];
  for (const input of planInputs) {
    (isCompileOptionInput(input) ? compile : link).push(input);
  }
  return { compile, link };
}

export function compileOptionTokens(planInputs = []) {
  return splitOptionInputs(planInputs).compile.map((input) => String(input.token));
}

export function isCompileSafeToken(token) {
  const value = String(token ?? '').trim();
  return !!value && !OBJECT_OR_ARCHIVE.test(value);
}

export function filterCompileTokens(tokens = []) {
  return tokens.filter(isCompileSafeToken);
}
