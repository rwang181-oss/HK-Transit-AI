// The MTR API returns Hong Kong wall time without a timezone designator.
export function mtrDepartureTime(row: { time?: string; valid?: string }): string {
  const time = row.time?.trim();
  if (!time || row.valid === 'N') return '';
  const iso = time.replace(' ', 'T');
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(iso) ? iso + '+08:00' : iso;
}
