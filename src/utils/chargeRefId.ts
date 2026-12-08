/** Java: DateTimeUtils.Today("yyMMddHHmmssSSS") */
export function buildChargeRefId(now: Date = new Date()): string {
  const p = (n: number, w: number) => String(n).padStart(w, '0');
  const yy = p(now.getFullYear() % 100, 2);
  const MM = p(now.getMonth() + 1, 2);
  const dd = p(now.getDate(), 2);
  const HH = p(now.getHours(), 2);
  const mm = p(now.getMinutes(), 2);
  const ss = p(now.getSeconds(), 2);
  const SSS = p(now.getMilliseconds(), 3);
  return `${yy}${MM}${dd}${HH}${mm}${ss}${SSS}`;
}