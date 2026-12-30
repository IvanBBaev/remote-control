/** Repository.name and ApprovalRequest.project both allow 128 UTF-16 code units. */
const MAX_PROJECT_LENGTH = 128;

/** Preserve complete code points when the boundary falls inside a surrogate pair. */
export function projectLabel(name: string): string {
  if (name.length <= MAX_PROJECT_LENGTH) return name;
  const last = MAX_PROJECT_LENGTH - 1;
  return name.slice(0, (name.codePointAt(last) ?? 0) > 0xffff ? last : MAX_PROJECT_LENGTH);
}
