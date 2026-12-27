/** Compares strings by Unicode code points, while `<` compares UTF-16 units and `localeCompare` depends on the language */
export default function compareCodePoints(a: string, b: string) {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    if (a[i] !== b[i]) return a.codePointAt(i)! - b.codePointAt(i)!;
  }

  return a.length - b.length;
}
