import { z } from "zod";

const date = z.iso.date();
const instant = z.union([
  z.iso.datetime({ offset: true }),
  z.iso.datetime({ offset: true, precision: -1 }),
]);
const compact = /^(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})$/u;
const slash = /^(?<year>\d{4})\/(?<month>\d{2})\/(?<day>\d{2})/u;
const compactZone = /(?<hour>[+-]\d{2})(?<minute>\d{2})$/u;
const zone = /(?:Z|[+-]\d{2}:\d{2})$/u;

// The ledger uses Shanghai local time unless a stamp specifies an offset.
// Keep date-only precision separate from an explicit midnight observation.
export function parseLedgerTime(raw: string | null) {
  if (!raw || raw.length > 40) {
    return;
  }
  const template = "$<year>-$<month>-$<day>";
  const stamp = raw
    .replace(compact, template)
    .replace(slash, template)
    .replace(compactZone, "$<hour>:$<minute>");
  const dateOnly = date.safeParse(stamp).success;
  const local = dateOnly ? `${stamp}T00:00:00` : stamp.replace(" ", "T");
  const iso = zone.test(local) ? local : `${local}+08:00`;
  if (!instant.safeParse(iso).success) {
    return;
  }
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) {
    return;
  }
  const day = new Date(time + 8 * 3_600_000).toISOString().slice(0, 10);
  const close = Date.parse(`${day}T15:00:00+08:00`);
  return { day, dateOnly, time, close };
}
