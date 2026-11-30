import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

const cikPattern = /^\d{10}$/u;
const accessionPattern = /^\d{10}-\d{2}-\d{6}$/u;
const reportForms = /^(?:10-[KQ]|20-F|40-F|6-K)(?:\/A)?$/u;
const calendarDate = /^\d{4}-\d{2}-\d{2}$/u;

const submissionsSchema = z.object({
  cik: z.coerce.number().int().positive(),
  name: z.string().trim().min(1),
  filings: z.object({
    recent: z.object({
      accessionNumber: z.array(z.string()),
      filingDate: z.array(z.string()),
      reportDate: z.array(z.string()),
      form: z.array(z.string()),
    }),
  }),
});

export interface SecFiling {
  accession: string;
  filedOn: string;
  form: string;
  reportDate: string;
  title: string;
  url: string;
}

export function recentFilings(data: unknown, cik: string): SecFiling[] {
  const result = submissionsSchema.parse(data);
  if (!cikPattern.test(cik) || Number(cik) !== result.cik) {
    throw new Error("Issuer identity mismatch");
  }
  const { recent } = result.filings;
  if (
    Object.values(recent).some((column) => column.length !== recent.form.length)
  ) {
    throw new Error("Invalid SEC filing directory");
  }
  return recent.form.flatMap((form, index) => {
    if (!reportForms.test(form)) {
      return [];
    }
    const accession = recent.accessionNumber[index];
    const filedOn = recent.filingDate[index];
    const reportDate = recent.reportDate[index] ?? "";
    if (
      !(
        accession &&
        accessionPattern.test(accession) &&
        filedOn &&
        calendarDate.test(filedOn)
      )
    ) {
      throw new Error("Invalid SEC filing identity");
    }
    // The index also links all exhibits, where foreign issuers often put their results.
    const url = `https://www.sec.gov/Archives/edgar/data/${result.cik}/${accession.replaceAll("-", "")}/${accession}-index.htm`;
    return [
      {
        accession,
        filedOn,
        form,
        reportDate,
        title: `${result.name} · ${form}`,
        url,
      },
    ];
  });
}

async function readPublicJson(
  response: Response,
  maxBytes: number
): Promise<unknown> {
  if (!(response.ok && response.body)) {
    await response.body?.cancel();
    throw new Error(`SEC request failed (HTTP ${response.status})`);
  }
  const chunks: Uint8Array[] = [];
  let byteCount = 0;
  // Breaking async iteration cancels the remaining response body.
  for await (const chunk of response.body) {
    byteCount += chunk.length;
    if (byteCount > maxBytes) {
      throw new Error("SEC response exceeds limit");
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function createSecClient(
  userAgent: string,
  request: typeof fetch = fetch
) {
  // The service is a sequential single-user worker. Space all SEC requests,
  // including submissions and facts requests from different mandate runs.
  let nextRequestAt = 0;
  const read = async (cik: string, facts: boolean, signal: AbortSignal) => {
    if (!cikPattern.test(cik)) {
      throw new Error("Invalid SEC issuer");
    }
    const slot = Math.max(Date.now(), nextRequestAt);
    nextRequestAt = slot + 500;
    await delay(Math.max(0, slot - Date.now()), undefined, { signal });
    const path = facts ? "api/xbrl/companyfacts" : "submissions";
    const response = await request(
      `https://data.sec.gov/${path}/CIK${cik}.json`,
      {
        headers: { Accept: "application/json", "User-Agent": userAgent },
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
      }
    );
    if (facts && response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    return readPublicJson(response, facts ? 64 * 1024 * 1024 : 8 * 1024 * 1024);
  };
  return {
    async listFilings(cik: string, signal: AbortSignal) {
      return recentFilings(await read(cik, false, signal), cik);
    },
    async companyFacts(cik: string, signal: AbortSignal) {
      const data = await read(cik, true, signal);
      if (data === null) {
        return {};
      }
      const result = z
        .object({
          cik: z.coerce.number().int(),
          facts: z.record(z.string(), z.record(z.string(), z.unknown())),
        })
        .parse(data);
      if (result.cik !== Number(cik)) {
        throw new Error("SEC fact issuer mismatch");
      }
      return result.facts;
    },
  };
}
