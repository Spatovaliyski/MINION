/**
 * What to call this phone or tablet in the list of paired devices, or null on a computer.
 * An iPad introduces itself as a Mac, so a Mac with a touch screen counts as one.
 */
export const phoneName = (userAgent: string, touchPoints: number): string | null => {
  if (/iPhone/.test(userAgent)) return 'iPhone';
  if (/iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1)) return 'iPad';
  // Android browsers say "Mobile" on phones and leave it out on tablets.
  if (/Android/.test(userAgent)) return /Mobile/.test(userAgent) ? 'Android phone' : 'Android tablet';
  return null;
};
