/** Strips hyphens/spaces so an ISBN is stored and searched in one canonical form. */
export function normalizeIsbn(value: string): string {
  return value.replace(/[\s-]/g, '');
}

export function isbn13CheckDigit(first12: string): number {
  const sum = first12.split('').reduce((acc, ch, i) => acc + Number(ch) * (i % 2 === 0 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10;
}

/** Valid ISBN-13: 13 digits with a correct check digit. */
export function isValidIsbn13(value: string): boolean {
  const v = normalizeIsbn(value);
  return /^\d{13}$/.test(v) && isbn13CheckDigit(v.slice(0, 12)) === Number(v[12]);
}
