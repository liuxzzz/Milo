import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { smicFilingEvidenceSchema } from "@milo/contracts";
import { load } from "cheerio/slim";

const directory = "https://www.smics.com/en/site/company_financialSummary";
const quarterHeading =
  /^(?<year>20\d{2})\s+(?<quarter>First|Second|Third|Fourth)\s+Quarter$/iu;
const quarters = ["first", "second", "third", "fourth"];
const previousEdition =
  /^smic-(?<year>20\d{2})q(?<quarter>[1-4])-[a-f0-9]{16}$/u;
const space = /\s+/gu;
const announcementDate =
  /Shanghai,?\s+China\s*[-–—,]\s*(?<month>[a-z]+)\s+(?<day>\d{1,2}),?\s+(?<year>20\d{2})/iu;
const months = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const earningsCaption =
  /SMIC REPORTS UNAUDITED RESULTS FOR THE THREE MONTHS ENDED\s+(?<month>[a-z]+)\s+(?<day>\d{1,2}),?\s+(?<year>20\d{2})/iu;

export interface SmicReportLink {
  quarter: number;
  url: string;
  year: number;
}
export interface SmicReport extends SmicReportLink {
  accession: string;
  filedOn: string;
  pages: string[];
}

export function smicDirectory(html: string): SmicReportLink[] {
  const $ = load(html);
  const section = $("#page_slide_0");
  if (!section.length) {
    throw new Error("SMIC quarterly earnings section missing");
  }
  const reports = new Map<number, SmicReportLink>();
  let heading: { year: number; quarter: number } | undefined;
  section.find("tr").each((_, row) => {
    const title = $(row).find("td.td_title");
    if (title.length) {
      const match = quarterHeading.exec(title.text().trim());
      heading = match?.groups
        ? {
            year: Number(match.groups.year),
            quarter:
              quarters.indexOf((match.groups.quarter ?? "").toLowerCase()) + 1,
          }
        : undefined;
    }
    $(row)
      .find("td.financial a[href]")
      .each((_index, anchor) => {
        if ($(anchor).text().trim() !== "Earnings Release") {
          return;
        }
        const raw = $(anchor).attr("href")?.trim();
        if (!(heading && raw)) {
          throw new Error("SMIC quarterly release missing period or link");
        }
        const url = smicFilingEvidenceSchema.shape.url.parse(
          new URL(raw, directory).href
        );
        const key = heading.year * 4 + heading.quarter;
        const prior = reports.get(key);
        if (prior && prior.url !== url) {
          throw new Error("Multiple SMIC documents for the same period");
        }
        reports.set(key, { ...heading, url });
      });
  });
  return [...reports.values()].sort(
    (a, b) => a.year - b.year || a.quarter - b.quarter
  );
}

function validateDocument(pages: string[], filing: SmicReportLink) {
  const [cover] = pages;
  const reportEnd = earningsCaption.exec(cover ?? "")?.groups;
  const expectedEnd = new Date(Date.UTC(filing.year, filing.quarter * 3, 0));
  if (
    !(
      cover?.includes("00981") &&
      reportEnd &&
      Number(reportEnd.year) === filing.year &&
      reportEnd.month?.toLowerCase() === months[expectedEnd.getUTCMonth()] &&
      Number(reportEnd.day) === expectedEnd.getUTCDate()
    )
  ) {
    throw new Error("SMIC PDF issuer or period mismatch");
  }
  const filed = announcementDate.exec(cover)?.groups;
  if (!filed) {
    throw new Error("SMIC announcement date unavailable");
  }
  const date = new Date(
    Date.UTC(
      Number(filed.year),
      months.indexOf((filed.month ?? "").toLowerCase()),
      Number(filed.day)
    )
  );
  if (
    date.getUTCDate() !== Number(filed.day) ||
    date.getUTCFullYear() !== Number(filed.year) ||
    date < expectedEnd
  ) {
    throw new Error("Invalid SMIC announcement date");
  }
  return date.toISOString().slice(0, 10);
}

async function readPages(bytes: Uint8Array, signal: AbortSignal) {
  // Load the text-only reader on demand; SEC runs and idle services do not need a PDF engine.
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    data: bytes,
    useWorkerFetch: false,
    useSystemFonts: false,
    disableFontFace: true,
    useWasm: false,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    if (doc.numPages > 60) {
      throw new Error("SMIC quarterly PDF exceeds page limit");
    }
    const pageNumbers = Array.from(
      // Notes after the financial tables can disclose revisions to earlier figures.
      { length: doc.numPages },
      (_, i) => i + 1
    );
    return await Promise.all(
      pageNumbers.map(async (number) => {
        signal.throwIfAborted();
        const page = await doc.getPage(number);
        const content = await page.getTextContent();
        const text = content.items
          .map((part) => ("str" in part ? part.str : ""))
          .join(" ")
          .replace(space, " ")
          .trim();
        if (text.length > 120_000) {
          throw new Error("SMIC PDF page exceeds text limit");
        }
        return text;
      })
    );
  } finally {
    await task.destroy();
  }
}

const transientCodes = new Set([
  "ECONNRESET",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);
const retryDelays = [300, 900] as const;

function temporaryNetworkError(error: unknown) {
  // Node fetch wraps socket/DNS errors in a TypeError. Messages alone cannot distinguish TLS or redirect failures.
  const causes = error instanceof Error ? [error, error.cause] : [];
  return causes.some(
    (cause) =>
      cause instanceof Error &&
      "code" in cause &&
      typeof cause.code === "string" &&
      transientCodes.has(cause.code)
  );
}

async function download(
  url: string,
  maxBytes: number,
  signal: AbortSignal,
  request: typeof fetch
) {
  const response = await request(url, {
    redirect: "error",
    signal,
  });
  if (!(response.ok && response.body)) {
    await response.body?.cancel();
    throw new Error(`SMIC official source returned HTTP ${response.status}`);
  }
  let total = 0;
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error("SMIC official document exceeds size limit");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function loadBytes(
  url: string,
  maxBytes: number,
  signal: AbortSignal,
  request: typeof fetch
) {
  // One overall budget includes the body, backoff, and any repeated GET of the same official URL.
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  async function attempt(index: number): Promise<Buffer> {
    deadline.throwIfAborted();
    try {
      return await download(url, maxBytes, deadline, request);
    } catch (error) {
      deadline.throwIfAborted();
      const wait = retryDelays[index];
      if (wait === undefined || !temporaryNetworkError(error)) {
        throw error;
      }
      await delay(wait, undefined, { signal: deadline });
      return attempt(index + 1);
    }
  }
  return attempt(0);
}

async function catchUpReports(
  year: number,
  quarter: number,
  latest: SmicReportLink,
  loadYear: (year: number) => Promise<SmicReportLink[]>
) {
  if (year * 4 + quarter > latest.year * 4 + latest.quarter) {
    throw new Error("SMIC quarterly directory lags saved report");
  }
  const current = await loadYear(year);
  const index = current.findIndex(
    (item) => item.year === year && item.quarter === quarter
  );
  if (index < 0) {
    throw new Error("Saved SMIC period missing from official directory");
  }
  const queue = current.slice(index);
  if (year < latest.year && queue.length < 3) {
    const following = await loadYear(year + 1);
    if (!following.length || following.some((item) => item.year !== year + 1)) {
      throw new Error("Missing archived SMIC quarterly directory");
    }
    queue.push(...following);
  }
  const batch = queue.slice(0, 3);
  const firstPeriod = year * 4 + quarter;
  if (
    batch.some(
      (item, offset) => item.year * 4 + item.quarter !== firstPeriod + offset
    )
  ) {
    // Preserve the cursor for a later retry while the issuer's archive has a gap.
    throw new Error("Intervening SMIC quarter missing from official directory");
  }
  return {
    queue: batch,
    hasMore: queue.length > 3 || (queue.at(-1)?.year ?? year) < latest.year,
  };
}

export function createSmicClient(request: typeof fetch = fetch) {
  const list = async (year: number | null, signal: AbortSignal) =>
    smicDirectory(
      (
        await loadBytes(
          year === null ? directory : `${directory}?year=${year}`,
          2 * 1024 * 1024,
          signal,
          request
        )
      ).toString("utf8")
    );
  const read = async (
    link: SmicReportLink,
    cursor: string | null,
    signal: AbortSignal
  ) => {
    const url = smicFilingEvidenceSchema.shape.url.parse(link.url);
    const bytes = await loadBytes(url, 8 * 1024 * 1024, signal, request);
    if (bytes.subarray(0, 5).toString() !== "%PDF-") {
      throw new Error("SMIC release is not a PDF document");
    }
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const accession = `smic-${link.year}q${link.quarter}-${hash}`;
    if (cursor === accession) {
      return null;
    }
    const pages = await readPages(new Uint8Array(bytes), signal);
    return {
      ...link,
      accession,
      pages,
      filedOn: validateDocument(pages, link),
    };
  };
  const findQuarter = async (
    year: number,
    quarter: number,
    signal: AbortSignal
  ) => {
    const archive = await list(year, signal);
    if (!archive.length || archive.some((item) => item.year !== year)) {
      throw new Error("Missing archived SMIC quarterly directory");
    }
    const link = archive.find((item) => item.quarter === quarter);
    return link ? read(link, null, signal) : null;
  };
  return {
    findQuarter,
    async readQuarter(year: number, quarter: number, signal: AbortSignal) {
      const report = await findQuarter(year, quarter, signal);
      if (!report) {
        throw new Error(
          "Requested SMIC quarter is missing from the official archive"
        );
      }
      return report;
    },
    async review(cursor: string | null, signal: AbortSignal) {
      const cursorPeriod = cursor && previousEdition.exec(cursor)?.groups;
      if (cursor && !cursorPeriod) {
        throw new Error("Invalid SMIC publication cursor");
      }
      let recent = await list(null, signal);
      if (!recent.length) {
        // A new calendar year can appear in the directory before its first release.
        recent = await list(new Date().getUTCFullYear() - 1, signal);
      }
      const latest = recent.at(-1);
      if (!latest) {
        throw new Error("SMIC quarterly directory has no published report");
      }
      // Include the last seen quarter so a republished PDF creates a new edition.
      const selected = cursorPeriod
        ? await catchUpReports(
            Number(cursorPeriod.year),
            Number(cursorPeriod.quarter),
            latest,
            (year) =>
              year === latest.year
                ? Promise.resolve(recent)
                : list(year, signal)
          )
        : { queue: [latest], hasMore: false };
      const { queue, hasMore } = selected;
      const releases = await Promise.all(
        queue.map((item) => read(item, cursor, signal))
      );
      return { reports: releases.filter((item) => item !== null), hasMore };
    },
  };
}
