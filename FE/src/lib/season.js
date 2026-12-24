// Seasonal storefront theme. Christmas runs on its own from 1 December to 6 January.
// VITE_FESTIVE=christmas forces it on (e.g. to preview it), VITE_FESTIVE=off turns it off.
const FORCED = import.meta.env.VITE_FESTIVE;

export function isChristmasSeason(date = new Date()) {
  if (FORCED === "christmas") return true;
  if (FORCED === "off") return false;
  const month = date.getMonth();
  const day = date.getDate();
  return month === 11 || (month === 0 && day <= 6);
}

export const FESTIVE = isChristmasSeason();
