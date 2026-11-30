const stockAccount = /^(?:fund_key|rzrq_fund_key|manual_id):\S/u;
const whitespace = /\s+/gu;

function normalized(value: string | null) {
  return (
    value?.normalize("NFKC").trim().replace(whitespace, " ").toUpperCase() ?? ""
  );
}

// Listings of the same company share its filing source, including Taiwan shares and US ADSs.
const directory = [
  {
    issuer: {
      source: "smic",
      issuerId: "688981",
      name: "中芯国际（沪 688981 / 港 00981）",
    },
    names: [
      "中芯国际",
      "中芯國際",
      "中芯国际集成电路制造有限公司",
      "中芯國際集成電路製造有限公司",
      "SMIC",
      "SEMICONDUCTOR MANUFACTURING INTERNATIONAL CORPORATION",
    ],
    listings: [
      {
        symbols: ["688981"],
        markets: ["SH", "SS", "SSE", "SHSE", "XSHG"],
        currency: "CNY",
      },
      {
        symbols: ["00981", "0981", "981"],
        markets: ["HK", "HKEX", "SEHK", "XHKG"],
        currency: "HKD",
      },
    ],
  },
  {
    issuer: { source: "sec", issuerId: "0001046179", name: "台积电（TSM）" },
    names: [
      "台积电",
      "台積電",
      "台湾积体电路制造股份有限公司",
      "台灣積體電路製造股份有限公司",
      "臺灣積體電路製造股份有限公司",
      "TSMC",
      "TAIWAN SEMICONDUCTOR MANUFACTURING COMPANY LIMITED",
      "TAIWAN SEMICONDUCTOR MANUFACTURING COMPANY",
      "TAIWAN SEMICONDUCTOR MANUFACTURING CO LTD",
    ],
    listings: [
      { symbols: ["TSM"], markets: ["NYSE", "XNYS", "US"], currency: "USD" },
      { symbols: ["2330"], markets: ["TW", "TWSE", "XTAI"], currency: "TWD" },
    ],
  },
  {
    issuer: { source: "sec", issuerId: "0001045810", name: "英伟达（NVDA）" },
    names: [
      "英伟达",
      "英偉達",
      "輝達",
      "辉达",
      "NVIDIA",
      "NVIDIA CORP",
      "NVIDIA CORP.",
      "NVIDIA CORPORATION",
    ],
    listings: [
      { symbols: ["NVDA"], markets: ["NASDAQ", "XNAS", "US"], currency: "USD" },
    ],
  },
  {
    issuer: { source: "sec", issuerId: "0000320193", name: "苹果（AAPL）" },
    names: [
      "苹果",
      "蘋果",
      "苹果公司",
      "蘋果公司",
      "APPLE",
      "APPLE INC.",
      "APPLE INC",
    ],
    listings: [
      { symbols: ["AAPL"], markets: ["NASDAQ", "XNAS", "US"], currency: "USD" },
    ],
  },
] as const;

export type SupportedIssuer = (typeof directory)[number]["issuer"];
export const supportedIssuers: readonly SupportedIssuer[] = directory.map(
  ({ issuer }) => issuer
);

export function issuerName({
  source,
  issuerId,
}: {
  source: SupportedIssuer["source"];
  issuerId: string;
}) {
  return (
    supportedIssuers.find(
      (item) => item.source === source && item.issuerId === issuerId
    )?.name ?? (source === "sec" ? `CIK ${issuerId}` : issuerId)
  );
}

type Listing = (typeof directory)[number]["listings"][number];
function hasMarket(symbol: string, listing: Listing) {
  return listing.symbols.some((code) =>
    listing.markets.some(
      (market) =>
        symbol === `${code}.${market}` ||
        symbol === `${market}:${code}` ||
        symbol === `${market}.${code}` ||
        ((market === "SH" || market === "HK" || market === "TW") &&
          symbol === market + code)
    )
  );
}

/** Match the imported security, using account identity only for its stock/fund query group. */
export function matchHoldingIssuer(
  account: {
    externalId: string;
    currency?: string | null;
    holdingsImported?: boolean;
  },
  holding: { symbol: string; name: string | null; currency: string | null }
): SupportedIssuer | null {
  if (
    !stockAccount.test(account.externalId) ||
    account.holdingsImported === false
  ) {
    return null;
  }
  const symbol = normalized(holding.symbol);
  const name = normalized(holding.name);
  const quoteCurrency = normalized(holding.currency);
  const matchesListing = (listing: Listing) => {
    if (quoteCurrency && quoteCurrency !== listing.currency) {
      return false;
    }
    if (hasMarket(symbol, listing)) {
      return true;
    }
    return (
      listing.symbols.some((code) => code === symbol) &&
      Boolean(name || quoteCurrency)
    );
  };
  return (
    directory.find(
      ({ names, listings }) =>
        (!name || names.some((alias) => alias === name)) &&
        listings.some(matchesListing)
    )?.issuer ?? null
  );
}
